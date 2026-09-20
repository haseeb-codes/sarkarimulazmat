import { AsyncLocalStorage } from 'node:async_hooks';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '$lib/server/generated/prisma/client';
import { env } from '$env/dynamic/private';

type WaitUntil = (task: Promise<unknown>) => void;
type DeferredTask = () => Promise<unknown>;

type DbStore = {
	pending: DeferredTask[];
	waitUntil?: WaitUntil;
};

const dbAls = new AsyncLocalStorage<DbStore>();

const globalForDb = globalThis as unknown as {
	prisma?: PrismaClient;
	prismaConnectionString?: string;
	boundDatabaseUrl?: string;
};

/**
 * Prisma prepared statements break on Supabase's transaction pooler (port 6543).
 * Hyperdrive and the session pooler (5432) both support them. Never rewrite
 * Hyperdrive URLs — they already point at Cloudflare's proxy.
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
	if (platformEnv?.HYPERDRIVE?.connectionString) return 'hyperdrive';
	if (platformEnv?.DATABASE_URL || globalForDb.boundDatabaseUrl || env.DATABASE_URL || env.DIRECT_URL) {
		return 'database_url';
	}
	return 'none';
}

/**
 * Prisma requires `@prisma/adapter-pg` (node-postgres). Hyperdrive is the pool —
 * keep a small per-isolate pool so homepage queries can run in parallel.
 */
function createClient(connectionString: string): PrismaClient {
	const adapter = new PrismaPg({
		connectionString,
		max: 5,
		connectionTimeoutMillis: 8_000,
		idleTimeoutMillis: 8_000,
		allowExitOnIdle: true
	});
	return new PrismaClient({ adapter });
}

function getClient(): PrismaClient {
	const connectionString = resolveDatabaseUrl();
	if (!connectionString) {
		throw new Error(
			'DATABASE_URL is not configured. Bind Hyperdrive or set DATABASE_URL in Cloudflare Pages → Settings → Variables and Secrets (Production).'
		);
	}

	if (globalForDb.prisma && globalForDb.prismaConnectionString === connectionString) {
		return globalForDb.prisma;
	}

	const prisma = createClient(connectionString);
	globalForDb.prisma = prisma;
	globalForDb.prismaConnectionString = connectionString;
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

function flushDeferred(store: DbStore): void {
	for (const thunk of store.pending) {
		const promise = thunk().catch((err) => {
			console.error('deferred db task failed', err);
		});
		store.waitUntil?.(promise);
	}
	store.pending.length = 0;
}

/**
 * Bind the per-request connection string (Hyperdrive) for the isolate, then
 * run the rest of the request. Analytics work is flushed after `resolve()`
 * via `waitUntil` so it cannot starve or delay job listings.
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

	const store: DbStore = { pending: [], waitUntil };

	return dbAls.run(store, async () => {
		try {
			return await fn();
		} finally {
			flushDeferred(store);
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
