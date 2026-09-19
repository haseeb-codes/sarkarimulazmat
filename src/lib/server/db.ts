import { AsyncLocalStorage } from 'node:async_hooks';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '$lib/server/generated/prisma/client';
import { env } from '$env/dynamic/private';
import pg from 'pg';

type DbStore = {
	pending: Promise<unknown>[];
};

const dbAls = new AsyncLocalStorage<DbStore>();

const globalForDb = globalThis as unknown as {
	prisma?: PrismaClient;
	pgPool?: pg.Pool;
};

function getClient(): PrismaClient {
	if (!globalForDb.prisma) {
		const connectionString = env.DATABASE_URL;
		if (!connectionString) {
			throw new Error('DATABASE_URL is not configured');
		}

		const pool =
			globalForDb.pgPool ??
			new pg.Pool({
				connectionString,
				// Each Netlify function instance has its own pool. Keep it small
				// so concurrent instances do not exhaust the database pooler.
				max: 5,
				connectionTimeoutMillis: 10_000,
				idleTimeoutMillis: 30_000
			});

		globalForDb.pgPool = pool;
		globalForDb.prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
	}

	return globalForDb.prisma;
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

/** Ensure deferred writes finish before Netlify freezes the function invocation. */
export async function withDb<T>(fn: () => Promise<T>): Promise<T> {
	const existing = dbAls.getStore();
	if (existing) return fn();

	const store: DbStore = { pending: [] };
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
 * The proxy creates the pooled client lazily after runtime environment variables load.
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
