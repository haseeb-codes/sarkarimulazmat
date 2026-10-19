import { AsyncLocalStorage } from 'node:async_hooks';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { env } from '$env/dynamic/private';

type WaitUntil = (task: Promise<unknown>) => void;
type DeferredTask = () => Promise<unknown>;

type DbStore = {
	pending: DeferredTask[];
	waitUntil?: WaitUntil;
	connectionString?: string;
	pool?: Pool;
	/** When set, `query`/`execute` run on this client (inside `transaction`). */
	client?: PoolClient;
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

/** Parameterized SELECT — returns rows. */
export async function query<T extends QueryResultRow = QueryResultRow>(
	text: string,
	params: unknown[] = []
): Promise<T[]> {
	const result = await getQueryable().query<T>(text, params);
	return result.rows;
}

/** Parameterized INSERT/UPDATE/DELETE — returns affected row count. */
export async function execute(text: string, params: unknown[] = []): Promise<number> {
	const result = await getQueryable().query(text, params);
	return result.rowCount ?? 0;
}

/**
 * Run work in a single DB transaction. Nested `query`/`execute` calls reuse the
 * same client. Does not nest — outer transaction wins if already inside one.
 */
export async function transaction<T>(fn: () => Promise<T>): Promise<T> {
	const store = dbAls.getStore();
	if (store?.client) {
		return fn();
	}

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
			return dbAls.run({ pending: [], client, pool }, async () => {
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

async function flushAndClose(store: DbStore): Promise<void> {
	const tasks = store.pending.splice(0, store.pending.length);

	for (const thunk of tasks) {
		try {
			await thunk();
		} catch (err) {
			console.error('deferred db task failed', err);
		}
	}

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
		connectionString: resolveDatabaseUrl(connectionString)
	};

	return dbAls.run(store, async () => {
		try {
			return await fn();
		} finally {
			const cleanup = flushAndClose(store);
			if (store.waitUntil) store.waitUntil(cleanup);
			else await cleanup;
		}
	});
}
