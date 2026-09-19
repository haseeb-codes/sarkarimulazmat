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

function resolveConnectionString(override?: string): string {
	const connectionString = override || env.DATABASE_URL;
	if (!connectionString) {
		throw new Error('DATABASE_URL is not configured');
	}
	return connectionString;
}

/**
 * Prisma requires `@prisma/adapter-pg` (node-postgres). There is no official
 * postgres.js adapter. With Cloudflare's `nodejs_compat` flag, `pg` works on
 * Workers/Pages; prefer Hyperdrive when configured for pooled TCP.
 */
function createClient(connectionString: string): PrismaClient {
	const adapter = new PrismaPg({
		connectionString,
		// Workers/Pages isolate concurrency is limited; keep the pool small.
		max: 5,
		connectionTimeoutMillis: 10_000,
		idleTimeoutMillis: 30_000
	});
	return new PrismaClient({ adapter });
}

function getClient(): PrismaClient {
	const store = dbAls.getStore();
	if (store?.prisma) return store.prisma;

	const connectionString = resolveConnectionString(store?.connectionString);

	// Reuse a process-global client in long-lived Node (dev / Netlify) when the
	// URL is unchanged. On Cloudflare, prefer request-scoped clients via withDb.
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
 */
export async function withDb<T>(
	fn: () => Promise<T>,
	connectionString?: string
): Promise<T> {
	const existing = dbAls.getStore();
	if (existing) return fn();

	const resolved = connectionString ? resolveConnectionString(connectionString) : undefined;
	const store: DbStore = {
		connectionString: resolved,
		pending: []
	};

	// On Cloudflare, create a request-scoped client when the platform URL differs
	// from the module-level default (e.g. Hyperdrive binding).
	if (resolved && resolved !== env.DATABASE_URL) {
		store.prisma = createClient(resolved);
	}

	return dbAls.run(store, async () => {
		try {
			return await fn();
		} finally {
			await Promise.allSettled(store.pending);
			if (store.prisma) {
				await store.prisma.$disconnect().catch(() => undefined);
			}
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
