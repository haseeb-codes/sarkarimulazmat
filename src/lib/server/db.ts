import { AsyncLocalStorage } from 'node:async_hooks';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '$lib/server/generated/prisma/client';
import { env } from '$env/dynamic/private';

type WaitUntil = (task: Promise<unknown>) => void;
type DeferredTask = () => Promise<unknown>;

type DbStore = {
	pending: DeferredTask[];
	waitUntil?: WaitUntil;
	connectionString?: string;
	prisma?: PrismaClient;
};

const dbAls = new AsyncLocalStorage<DbStore>();

const globalForDb = globalThis as unknown as {
	/** Local/dev only — never reuse across Cloudflare Worker requests. */
	devPrisma?: PrismaClient;
	devPrismaConnectionString?: string;
	boundDatabaseUrl?: string;
};

/**
 * Prisma prepared statements break on Supabase's transaction pooler (port 6543).
 * Hyperdrive and Neon’s `-pooler` host (PgBouncer) are fine with the pg adapter.
 * Never rewrite Hyperdrive URLs — they already point at Cloudflare's proxy.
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

/**
 * Hyperdrive already pools at the network layer. Keep the Worker-side pool tiny.
 * Creating a new client per request is the Cloudflare-recommended pattern.
 */
function createClient(connectionString: string): PrismaClient {
	const adapter = new PrismaPg({
		connectionString,
		max: 1,
		// Neon compute can be cold after idle; allow time to wake.
		connectionTimeoutMillis: 60_000,
		idleTimeoutMillis: 5_000,
		allowExitOnIdle: true
	});
	return new PrismaClient({ adapter });
}

function getClient(): PrismaClient {
	const store = dbAls.getStore();
	if (store?.prisma) return store.prisma;

	const connectionString = resolveDatabaseUrl(store?.connectionString);
	if (!connectionString) {
		throw new Error(
			'DATABASE_URL is not configured. Bind Hyperdrive or set DATABASE_URL in Cloudflare Pages → Settings → Variables and Secrets (Production).'
		);
	}

	// Request-scoped client (Cloudflare Workers / withDb).
	if (store) {
		store.prisma = createClient(connectionString);
		return store.prisma;
	}

	// Local scripts / rare paths outside withDb — reuse one Node process client.
	if (globalForDb.devPrisma && globalForDb.devPrismaConnectionString === connectionString) {
		return globalForDb.devPrisma;
	}

	const prisma = createClient(connectionString);
	globalForDb.devPrisma = prisma;
	globalForDb.devPrismaConnectionString = connectionString;
	return prisma;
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

async function flushAndClose(store: DbStore): Promise<void> {
	// Run sequentially so visitor upserts finish before search_logs / page_views
	// that reference visitor_id (parallel flush caused P2003 after DB migrations).
	const tasks = store.pending.splice(0, store.pending.length);

	for (const thunk of tasks) {
		try {
			await thunk();
		} catch (err) {
			console.error('deferred db task failed', err);
		}
	}

	const prisma = store.prisma;
	store.prisma = undefined;
	if (prisma) {
		await prisma.$disconnect().catch(() => undefined);
	}
}

/**
 * Bind Hyperdrive for this request and create a request-scoped Prisma client.
 * Do not reuse pg pools across Worker requests — stale sockets hang for ~timeout
 * then 500 (seen as "load more" failing after a successful first page).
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

/**
 * Default export keeps working for existing `import db from '$lib/server/db'`.
 * The proxy creates the client lazily after runtime environment variables load.
 */
const db = new Proxy({} as PrismaClient, {
	get(_target, prop, _receiver) {
		const client = getClient();
		const value = Reflect.get(client, prop, client);
		if (typeof value === 'function') {
			return value.bind(client);
		}
		return value;
	}
});

export default db;
