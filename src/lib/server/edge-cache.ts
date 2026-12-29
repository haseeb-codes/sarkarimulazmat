import { AsyncLocalStorage } from 'node:async_hooks';
import type { CacheStorage } from '@cloudflare/workers-types';
import { scheduleBackground } from '$lib/server/db';

/**
 * Cross-isolate cache for public read results. In-memory maps stay in front of
 * this, so a warm process never waits on it. Local dev has no Cache API and
 * skips both the read and the write.
 */
const EDGE_CACHE_TTL_S = 30 * 60;
const MEMORY_CACHE_MAX_ENTRIES = 500;

const edgeCacheAls = new AsyncLocalStorage<CacheStorage | null>();

type MemoryEntry = {
	value: unknown;
	expiresAt: number;
};

const globalForCache = globalThis as unknown as {
	nodeMemoryCache?: Map<string, MemoryEntry>;
};

function getMemoryCache(): Map<string, MemoryEntry> {
	if (!globalForCache.nodeMemoryCache) {
		globalForCache.nodeMemoryCache = new Map();
	}
	return globalForCache.nodeMemoryCache;
}

function memoryCacheGet<T>(key: string): T | undefined {
	const cache = getMemoryCache();
	const entry = cache.get(key);
	if (!entry) return undefined;
	if (entry.expiresAt <= Date.now()) {
		cache.delete(key);
		return undefined;
	}
	// Refresh LRU order on hit.
	cache.delete(key);
	cache.set(key, entry);
	return entry.value as T;
}

function memoryCacheSet<T>(key: string, value: T, ttlSeconds: number): void {
	const cache = getMemoryCache();
	if (cache.has(key)) {
		cache.delete(key);
	} else if (cache.size >= MEMORY_CACHE_MAX_ENTRIES) {
		const oldestKey = cache.keys().next().value;
		if (oldestKey !== undefined) cache.delete(oldestKey);
	}
	cache.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
}

type Envelope<T> = { v: T };
type CacheKey = Parameters<CacheStorage['default']['match']>[0];
type CacheResponse = Parameters<CacheStorage['default']['put']>[1];

export function bindEdgeCache<T>(caches: CacheStorage | null, fn: () => T): T {
	return edgeCacheAls.run(caches, fn);
}

async function cacheRequest(key: string): Promise<CacheKey> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
	const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
	return new Request(`https://edge-cache.internal/${hex}`) as unknown as CacheKey;
}

/** `undefined` means miss. Cached `null` / `0` / `[]` are hits. */
export async function edgeCacheGet<T>(key: string): Promise<T | undefined> {
	const caches = edgeCacheAls.getStore();
	if (!caches?.default) return memoryCacheGet<T>(key);
	try {
		const response = await caches.default.match(await cacheRequest(key));
		if (!response) return undefined;
		const body = (await response.json()) as Envelope<T>;
		if (!body || !('v' in body)) return undefined;
		return body.v;
	} catch (err) {
		console.error('edge cache read failed', err);
		return undefined;
	}
}

export function edgeCacheSet<T>(key: string, value: T, ttlSeconds = EDGE_CACHE_TTL_S): void {
	const caches = edgeCacheAls.getStore();
	if (!caches?.default) {
		memoryCacheSet(key, value, ttlSeconds);
		return;
	}
	const cache = caches.default;
	scheduleBackground(
		(async () => {
			const response = new Response(JSON.stringify({ v: value } satisfies Envelope<T>), {
				headers: {
					'content-type': 'application/json; charset=utf-8',
					'cache-control': `public, max-age=${ttlSeconds}`
				}
			});
			await cache.put(await cacheRequest(key), response as unknown as CacheResponse);
		})()
	);
}

/** Read the shared cache, otherwise load and store. Does not touch the in-memory layer. */
export async function withEdgeCache<T>(
	key: string,
	load: () => Promise<T>,
	ttlSeconds = EDGE_CACHE_TTL_S
): Promise<T> {
	const hit = await edgeCacheGet<T>(key);
	if (hit !== undefined) return hit;
	const value = await load();
	edgeCacheSet(key, value, ttlSeconds);
	return value;
}
