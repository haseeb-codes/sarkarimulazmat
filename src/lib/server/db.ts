import { AsyncLocalStorage } from 'node:async_hooks';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '$lib/server/generated/prisma/client';
import { env } from '$env/dynamic/private';

type DbStore = {
	connectionString?: string;
	prisma?: PrismaClient;
	pending: Promise<unknown>[];
};

const dbAls = new AsyncLocalStorage<DbStore>();

const globalForDb = globalThis as unknown as {
	prisma?: PrismaClient;
	prismaConnectionString?: string;
};

export function resolveDatabaseUrl(override?: string): string | undefined {
	const value = override || env.DATABASE_URL;
	return value?.trim() ? value.trim() : undefined;
}

/**
 * Prisma requires `@prisma/adapter-pg` (node-postgres). With Cloudflare's
 * `nodejs_compat` flag, `pg` can use TCP; Hyperdrive is preferred when available.
 */
function createClient(connectionString: string): PrismaClient {
	const adapter = new PrismaPg({
		connectionString,
		// Homepage streams several queries in parallel (count, list, facets,
		// visitor tracking). max:1 caused intermittent pool timeouts on CF.
		max: 5,
		connectionTimeoutMillis: 20_000,
		idleTimeoutMillis: 10_000
	});
	return new PrismaClient({ adapter });
}

function getClient(): PrismaClient {
	const store = dbAls.getStore();
	if (store?.prisma) return store.prisma;

	const connectionString = resolveDatabaseUrl(store?.connectionString);
	if (!connectionString) {
		throw new Error(
			'DATABASE_URL is not configured. Set it in Cloudflare Pages → Settings → Environment variables (Production).'
		);
	}

	// Long-lived Node (local / some hosts): reuse one client.
	if (globalForDb.prisma && globalForDb.prismaConnectionString === connectionString) {
		return globalForDb.prisma;
	}

	const prisma = createClient(connectionString);
	globalForDb.prisma = prisma;
	globalForDb.prismaConnectionString = connectionString;
	return prisma;
}

/**
 * Register database work that may continue after the response resolves.
 * The request hook waits for registered work before returning the response.
 */
export function deferDb(task: Promise<unknown>): void {
	const store = dbAls.getStore();
	if (store) {
		store.pending.push(task.catch(() => undefined));
	} else {
		void task.catch(() => undefined);
	}
}

/**
 * Run work with an optional per-request connection string (Cloudflare
 * `platform.env.DATABASE_URL` or Hyperdrive) and flush deferred DB tasks
 * before the isolate returns.
 *
 * Do not create/disconnect a request-scoped PrismaClient here: SvelteKit
 * streaming `load` promises keep querying after `resolve()` returns the
 * Response. Disconnecting in `finally` races those streams and surfaces as
 * empty listings while fast queries (counts) still succeed.
 */
export async function withDb<T>(
	fn: () => Promise<T>,
	connectionString?: string
): Promise<T> {
	const existing = dbAls.getStore();
	if (existing) return fn();

	const store: DbStore = {
		connectionString: resolveDatabaseUrl(connectionString),
		pending: []
	};

	return dbAls.run(store, async () => {
		try {
			return await fn();
		} finally {
			await Promise.allSettled(store.pending);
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
