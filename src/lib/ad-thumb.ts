/**
 * Client-side cache for job-card ad thumbnail existence.
 * Cards render without waiting; thumbs appear once a probe succeeds.
 */

type ThumbStatus = 'pending' | 'ok' | 'missing';

type Listener = () => void;

const cache = new Map<string, ThumbStatus>();
const listeners = new Set<Listener>();

function notify() {
	for (const listener of listeners) listener();
}

/** Current probe status for a thumb URL, if any request has started. */
export function getAdThumbStatus(url: string): ThumbStatus | undefined {
	return cache.get(url);
}

/** Subscribe to cache updates after probes settle. */
export function subscribeAdThumbs(listener: Listener): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/**
 * Start a non-blocking existence probe (Image load). No-op if already cached or in flight.
 * Safe to call from many cards for the same URL.
 */
export function ensureAdThumb(url: string) {
	const trimmed = url.trim();
	if (!trimmed || cache.has(trimmed)) return;

	cache.set(trimmed, 'pending');

	const img = new Image();
	img.onload = () => {
		cache.set(trimmed, 'ok');
		notify();
	};
	img.onerror = () => {
		cache.set(trimmed, 'missing');
		notify();
	};
	img.src = trimmed;
}
