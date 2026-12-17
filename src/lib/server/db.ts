import { AsyncLocalStorage } from 'node:async_hooks';
import { Pool, types, type PoolClient, type QueryResultRow } from 'pg';
import { env } from '$env/dynamic/private';

/**
 * Parse PostgreSQL `DATE` (OID 1082) as UTC midnight instead of local midnight.
 * By default `pg` builds local-time `Date` instances, which shifts
 * `.toISOString().slice(0, 10)` back by 1 day on UTC+ machines (e.g. PKT).
 */
types.setTypeParser(types.builtins.DATE, (val: string) => {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(val);
	if (match) {
		return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
	}
	return new Date(val);
});

type WaitUntil = (task: Promise<unknown>) => void;
type DeferredTask = () => Promise<unknown>;

type DbStore = {
	pending: DeferredTask[];
	waitUntil?: WaitUntil;
	connectionString?: string;
	pool?: Pool;
	/** When set, `query`/`execute` run on this client (inside `transaction`). */
	client?: PoolClient;
	/**
	 * Queries scheduled on this request but not finished.
	 * Includes ones still waiting for the single pooled connection.
	 */
	inflight: number;
	/** Wakes `waitForDbIdle` when `inflight` drops to 0. */
	onIdle?: () => void;
	/**
	 * Serializes pool checkouts. pg counts queue time toward
	 * `connectionTimeoutMillis`, so parallel chart queries on a max-1 pool
	 * time out before they ever run.
	 */
	tail?: Promise<void>;
};

const dbAls = new AsyncLocalStorage<DbStore>();

const globalForDb = globalThis as unknown as {
	/** Local/dev only — never reuse across Cloudflare Worker requests. */
	devPool?: Pool;
	devPoolConnectionString?: string;
	boundDatabaseUrl?: string;
};

/**
 * Hyperdrive and Neon’s `-pooler` host (PgBouncer) are fine with short-lived clients.
 * Never rewrite Hyperdrive URLs — they already point at Cloudflare's proxy.
 * Supabase transaction pooler (port 6543) is rewritten to session port when needed.
 */
function sanitizeWorkerConnectionString(url: string): string {
	try {
		const parsed = new URL(url);
		const host = parsed.hostname.toLowerCase();
		if (host.includes('hyperdrive') || host.endsWith('.cf.pgbouncer.cloudflare.com')) {
			return url;
		}

		const usesTransactionPooler =
			parsed.port === '6543' || parsed.searchParams.get('pgbouncer') === 'true';
		if (usesTransactionPooler) {
			parsed.port = '5432';
			parsed.searchParams.delete('pgbouncer');
		}
		return parsed.toString();
	} catch {
		return url;
	}
}

export function resolveDatabaseUrl(override?: string): string | undefined {
	const raw = override || globalForDb.boundDatabaseUrl || env.DATABASE_URL || env.DIRECT_URL;
	const trimmed = raw?.trim();
	if (!trimmed) return undefined;
	return sanitizeWorkerConnectionString(trimmed);
}

/** Persist the runtime URL so streamed `load` promises still hit Hyperdrive after hooks finish. */
export function bindDatabaseUrl(url?: string): string | undefined {
	const resolved = resolveDatabaseUrl(url);
	if (resolved) globalForDb.boundDatabaseUrl = resolved;
	return globalForDb.boundDatabaseUrl;
}

export function databaseConnectionSource(
	platformEnv?: App.Platform['env']
): 'hyperdrive' | 'database_url' | 'none' {
	if (platformEnv?.DATABASE_URL?.trim() || env.DATABASE_URL?.trim() || env.DIRECT_URL?.trim()) {
		return 'database_url';
	}
	if (platformEnv?.HYPERDRIVE?.connectionString) return 'hyperdrive';
	if (globalForDb.boundDatabaseUrl) return 'database_url';
	return 'none';
}

function requireConnectionString(store?: DbStore): string {
	const connectionString = resolveDatabaseUrl(store?.connectionString);
	if (!connectionString) {
		throw new Error(
			'DATABASE_URL is not configured. Bind Hyperdrive or set DATABASE_URL in Cloudflare Pages → Settings → Variables and Secrets (Production).'
		);
	}
	return connectionString;
}

function createPool(connectionString: string): Pool {
	return new Pool({
		connectionString,
		max: 1,
		connectionTimeoutMillis: 60_000,
		idleTimeoutMillis: 5_000,
		allowExitOnIdle: true
	});
}

/**
 * Request-scoped `pg` pool. Hyperdrive already pools at the network layer —
 * keep the Worker-side pool tiny. Do not reuse pools across Worker requests.
 */
export function getPool(): Pool {
	const store = dbAls.getStore();
	if (store?.pool) return store.pool;

	const connectionString = requireConnectionString(store);

	if (store) {
		store.pool = createPool(connectionString);
		return store.pool;
	}

	if (globalForDb.devPool && globalForDb.devPoolConnectionString === connectionString) {
		return globalForDb.devPool;
	}

	const pool = createPool(connectionString);
	globalForDb.devPool = pool;
	globalForDb.devPoolConnectionString = connectionString;
	return pool;
}

type Queryable = Pick<Pool, 'query'> | PoolClient;

function getQueryable(): Queryable {
	const store = dbAls.getStore();
	if (store?.client) return store.client;
	return getPool();
}

function finishInflight(store: DbStore): void {
	store.inflight -= 1;
	if (store.inflight === 0) {
		const notify = store.onIdle;
		store.onIdle = undefined;
		notify?.();
	}
}

/**
 * Run `work` on this request's single connection, after any query already
 * scheduled. Count it as in flight immediately so request teardown cannot
 * close the pool while it is still queued.
 */
function schedule<T>(work: () => Promise<T>): Promise<T> {
	const store = dbAls.getStore();
	if (!store) return work();

	store.inflight += 1;
	// A transaction already holds the only client. Queueing here would wait
	// on the transaction that is waiting for this query.
	if (store.client) {
		return work().finally(() => finishInflight(store));
	}

	const prev = store.tail ?? Promise.resolve();
	const run = prev.catch(() => undefined).then(work);
	store.tail = run.then(
		() => undefined,
		() => undefined
	);
	return run.finally(() => finishInflight(store));
}

/** Parameterized SELECT — returns rows. */
export async function query<T extends QueryResultRow = QueryResultRow>(
	text: string,
	params: unknown[] = []
): Promise<T[]> {
	return schedule(async () => {
		const result = await getQueryable().query<T>(text, params);
		return result.rows;
	});
}

/** Parameterized INSERT/UPDATE/DELETE — returns affected row count. */
export async function execute(text: string, params: unknown[] = []): Promise<number> {
	return schedule(async () => {
		const result = await getQueryable().query(text, params);
		return result.rowCount ?? 0;
	});
}

/**
 * Run work in a single DB transaction. Nested `query`/`execute` calls reuse the
 * same client. Does not nest — outer transaction wins if already inside one.
 */
export async function transaction<T>(fn: () => Promise<T>): Promise<T> {
	// Already inside a transaction: nested calls reuse the outer client.
	if (dbAls.getStore()?.client) return fn();
	// Hold the single connection for the whole transaction so streamed queries
	// cannot check it out (or close the pool) mid-BEGIN.
	return schedule(() => transactionBody(fn));
}

async function transactionBody<T>(fn: () => Promise<T>): Promise<T> {
	const store = dbAls.getStore();
	const pool = getPool();
	const client = await pool.connect();
	try {
		await client.query('BEGIN');
		const run = async () => {
			if (store) {
				store.client = client;
				try {
					const result = await fn();
					await client.query('COMMIT');
					return result;
				} catch (err) {
					await client.query('ROLLBACK');
					throw err;
				} finally {
					store.client = undefined;
				}
			}

			// Outside withDb (scripts): temporarily nest a store with this client.
			return dbAls.run({ pending: [], client, pool, inflight: 0 }, async () => {
				try {
					const result = await fn();
					await client.query('COMMIT');
					return result;
				} catch (err) {
					await client.query('ROLLBACK');
					throw err;
				}
			});
		};
		return await run();
	} finally {
		client.release();
	}
}

/**
 * Queue analytics writes until after the page has loaded.
 * Pass a thunk so the query does not compete with listing queries.
 */
export function deferDb(task: Promise<unknown> | DeferredTask): void {
	const thunk: DeferredTask = typeof task === 'function' ? task : () => task;
	const store = dbAls.getStore();
	if (store) {
		store.pending.push(thunk);
		return;
	}
	void thunk().catch((err) => {
		console.error('deferred db task failed', err);
	});
}

/** Keep a promise alive on Cloudflare without blocking the response. */
export function scheduleBackground(task: Promise<unknown>): void {
	const tracked = task.catch((err) => {
		console.error('background task failed', err);
	});
	const store = dbAls.getStore();
	if (store?.waitUntil) {
		store.waitUntil(tracked);
		return;
	}
	void tracked;
}

/**
 * Streamed `load` promises keep querying after `resolve()` returns.
 * `pool.end()` does not hand the connection to those waiters — they sit until
 * `connectionTimeoutMillis` and the chart fails. Wait until scheduled work
 * has actually finished before closing.
 */
async function waitForDbIdle(store: DbStore): Promise<void> {
	for (;;) {
		if (store.inflight === 0) {
			// The next query in a sequential loop is scheduled as a microtask
			// after this one finishes. Give it a turn before treating the pool as idle.
			await new Promise((resolve) => setTimeout(resolve, 0));
			if (store.inflight === 0) return;
		}
		await new Promise<void>((resolve) => {
			store.onIdle = resolve;
		});
	}
}

async function flushAndClose(store: DbStore): Promise<void> {
	// Charts (and other streamed reads) first, then analytics writes.
	await waitForDbIdle(store);

	const tasks = store.pending.splice(0, store.pending.length);

	for (const thunk of tasks) {
		try {
			await thunk();
		} catch (err) {
			console.error('deferred db task failed', err);
		}
	}

	await waitForDbIdle(store);

	store.client = undefined;
	const pool = store.pool;
	store.pool = undefined;
	if (pool) {
		await pool.end().catch(() => undefined);
	}
}

/**
 * Bind Hyperdrive for this request. The `pg` pool is created lazily on first use.
 */
export async function withDb<T>(
	fn: () => Promise<T>,
	connectionString?: string,
	waitUntil?: WaitUntil
): Promise<T> {
	bindDatabaseUrl(connectionString);

	const existing = dbAls.getStore();
	if (existing) {
		if (waitUntil && !existing.waitUntil) existing.waitUntil = waitUntil;
		return fn();
	}

	const store: DbStore = {
		pending: [],
		waitUntil,
		connectionString: resolveDatabaseUrl(connectionString),
		inflight: 0
	};

	return dbAls.run(store, async () => {
		try {
			return await fn();
		} finally {
			// Do not await: streamed chart queries must be able to finish while
			// the response is already going out. `waitUntil` keeps the Worker
			// alive; in local dev the process stays up on its own.
			const cleanup = flushAndClose(store).catch((err) => {
				console.error('db cleanup failed', err);
			});
			if (store.waitUntil) store.waitUntil(cleanup);
		}
	});
}
