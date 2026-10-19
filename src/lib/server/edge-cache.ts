import { AsyncLocalStorage } from 'node:async_hooks';
import type { CacheStorage } from '@cloudflare/workers-types';
import { scheduleBackground } from '$lib/server/db';

/**
 * Cross-isolate cache for public read results. In-memory maps stay in front of
 * this, so a warm process never waits on it. Local dev has no Cache API and
 * skips both the read and the write.
 */
const EDGE_CACHE_TTL_S = 30 * 60;

const edgeCacheAls = new AsyncLocalStorage<CacheStorage | null>();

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
	if (!caches?.default) return undefined;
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
	if (!caches?.default) return;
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
