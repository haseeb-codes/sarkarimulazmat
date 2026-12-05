import type { Handle } from '@sveltejs/kit';
import { isHttpError, isRedirect, redirect } from '@sveltejs/kit';
import { sequence } from '@sveltejs/kit/hooks';
import { env } from '$env/dynamic/private';
import { handle as authHandle } from './auth';
import { bindEdgeCache } from '$lib/server/edge-cache';
import { bindDatabaseUrl, deferDb, resolveDatabaseUrl, withDb } from '$lib/server/db';
import { insertPageView, linkVisitorToUserRaw, upsertVisitor } from '$lib/server/analytics-raw';
import { parseClientDevice, shouldSkipVisitorTracking } from '$lib/server/request-context';
import {
	isAdminLoginPath,
	isAdminPath,
	readAdminAuthenticated
} from '$lib/server/admin-auth';

const VISITOR_COOKIE = 'visitor_id';
/** Skip visitor/page-view writes for this long after the last one. */
const ANALYTICS_SEEN_COOKIE = 'visitor_seen';
const ONE_YEAR_S = 60 * 60 * 24 * 365;
const ANALYTICS_SEEN_S = 30 * 60;

function runtimeConnectionString(platformEnv?: App.Platform['env']): string | undefined {
	// Prefer DATABASE_URL from Pages Variables/Secrets so dashboard updates take
	// effect without re-pointing Hyperdrive. Hyperdrive remains the fallback.
	return bindDatabaseUrl(
		platformEnv?.DATABASE_URL ||
			platformEnv?.HYPERDRIVE?.connectionString ||
			resolveDatabaseUrl()
	);
}

function platformWaitUntil(event: Parameters<Handle>[0]['event']) {
	const ctx = event.platform?.ctx;
	return ctx?.waitUntil?.bind(ctx);
}

function missingRuntimeConfig(): string[] {
	const missing: string[] = [];
	if (!env.AUTH_SECRET?.trim()) missing.push('AUTH_SECRET');
	if (!resolveDatabaseUrl()) missing.push('DATABASE_URL');
	return missing;
}

/** Fail fast with a readable page instead of Cloudflare Error 1101. */
const configHandle: Handle = async ({ event, resolve }) => {
	const platformEnv = event.platform?.env;
	const connectionString = runtimeConnectionString(platformEnv);

	const missing = missingRuntimeConfig().filter((key) => {
		if (key === 'DATABASE_URL') return !connectionString;
		if (key === 'AUTH_SECRET') {
			return !(env.AUTH_SECRET?.trim() || platformEnv?.AUTH_SECRET);
		}
		return true;
	});

	if (missing.length > 0 && !event.url.pathname.startsWith('/health')) {
		const body = [
			'Sarkari Mulazmat is missing Cloudflare environment variables:',
			'',
			...missing.map((k) => `  - ${k}`),
			'',
			'Set them in: Cloudflare Dashboard → Workers & Pages → sarkarimulazmat → Settings → Variables and Secrets',
			'(Production). Then retry the deployment / hard-refresh.'
		].join('\n');
		return new Response(body, {
			status: 503,
			headers: { 'content-type': 'text/plain; charset=utf-8' }
		});
	}

	return resolve(event);
};

/**
 * Bind the runtime DB URL for the isolate, then resolve the request.
 * Visitor/search writes are queued and flushed via waitUntil after listings.
 */
const dbHandle: Handle = async ({ event, resolve }) => {
	const connectionString = runtimeConnectionString(event.platform?.env);
	return bindEdgeCache(event.platform?.caches ?? null, async () =>
		withDb(async () => resolve(event), connectionString, platformWaitUntil(event))
	);
};

function getClientIp(event: Parameters<Handle>[0]['event']): string | undefined {
	const fromHeaders =
		event.request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
		event.request.headers.get('x-real-ip');
	if (fromHeaders) return fromHeaders;

	try {
		return event.getClientAddress();
	} catch {
		return undefined;
	}
}

const adminHandle: Handle = async ({ event, resolve }) => {
	const { pathname } = event.url;
	if (!isAdminPath(pathname)) {
		return resolve(event);
	}

	const authenticated = readAdminAuthenticated(event.cookies);
	event.locals.adminAuthenticated = authenticated;

	if (isAdminLoginPath(pathname)) {
		return resolve(event);
	}

	if (!authenticated) {
		const redirectTo = pathname === '/admin' ? '/admin' : pathname;
		redirect(303, `/admin/login?redirectTo=${encodeURIComponent(redirectTo)}`);
	}

	return resolve(event);
};

const visitorHandle: Handle = async ({ event, resolve }) => {
	const ip = getClientIp(event);
	event.locals.clientIp = ip;

	const rawUa = event.request.headers.get('user-agent');
	const device = parseClientDevice(rawUa);
	event.locals.userAgent = device.userAgent;
	event.locals.browser = device.browser;
	event.locals.browserVersion = device.browserVersion;
	event.locals.os = device.os;
	event.locals.deviceType = device.deviceType;

	const skipTracking = shouldSkipVisitorTracking(event.url.pathname, rawUa);

	if (skipTracking) {
		const existing = event.cookies.get(VISITOR_COOKIE);
		if (existing) event.locals.visitorId = existing;
		return resolve(event);
	}

	let visitorId = event.cookies.get(VISITOR_COOKIE);
	const hadVisitor = Boolean(visitorId);

	if (!visitorId) {
		visitorId = crypto.randomUUID();
		event.cookies.set(VISITOR_COOKIE, visitorId, {
			path: '/',
			httpOnly: true,
			secure: event.url.protocol === 'https:',
			sameSite: 'lax',
			maxAge: ONE_YEAR_S
		});
	}

	event.locals.visitorId = visitorId;

	// One write per half hour. Repeat page views in that window must not open Neon.
	// A brand-new visitor id still writes, so later search logs have a parent row.
	if (hadVisitor && event.cookies.get(ANALYTICS_SEEN_COOKIE) === '1') {
		return resolve(event);
	}

	event.cookies.set(ANALYTICS_SEEN_COOKIE, '1', {
		path: '/',
		httpOnly: true,
		secure: event.url.protocol === 'https:',
		sameSite: 'lax',
		maxAge: ANALYTICS_SEEN_S
	});

	// Upsert so cookies from a previous DB (e.g. after migrating to Neon) still work.
	// Keep visitor + page view in one task so the FK parent exists before the child row.
	const path = event.url.pathname;
	const query = event.url.search || null;
	const referrer = event.request.headers.get('referer') || null;
	deferDb(async () => {
		await upsertVisitor(visitorId, ip);
		await insertPageView({
			visitorId,
			ipAddress: ip,
			path,
			query,
			referrer
		});
	});

	return resolve(event);
};

/** Auth.js session cookie, including `__Secure-` prefix and chunked `.0`, `.1` parts. */
const SESSION_COOKIE_RE = /(^|\.|-)authjs\.session-token(\.\d+)?$/;

const linkVisitorHandle: Handle = async ({ event, resolve }) => {
	// Anonymous visitors have no session to decode — skip Auth.js work on every request.
	const hasSessionCookie = event.cookies
		.getAll()
		.some((cookie) => SESSION_COOKIE_RE.test(cookie.name));
	if (!hasSessionCookie) return resolve(event);

	const session = await event.locals.auth();
	if (session?.user?.id) {
		event.locals.userId = session.user.id;
	}
	if (session?.user?.id && event.locals.visitorId && !isAdminPath(event.url.pathname)) {
		const visitorId = event.locals.visitorId;
		const userId = session.user.id;
		deferDb(() => linkVisitorToUserRaw(visitorId, userId));
	}
	return resolve(event);
};

const ALLOWED_API_CORS_ORIGIN_RE =
	/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$|^https:\/\/(www\.)?sarkarimulazmat\.pk$/;

function buildApiCorsHeaders(origin: string): Record<string, string> {
	return {
		'access-control-allow-origin': origin,
		'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
		'access-control-allow-headers': 'Authorization, Content-Type, Accept',
		'access-control-max-age': '86400',
		vary: 'Origin'
	};
}

/** Allow Flutter Web (and approved origins) to call `/api/v1/*` cross-origin. */
const apiCorsHandle: Handle = async ({ event, resolve }) => {
	if (!event.url.pathname.startsWith('/api/v1/')) {
		return resolve(event);
	}

	const origin = event.request.headers.get('origin');
	const allowed = Boolean(origin && ALLOWED_API_CORS_ORIGIN_RE.test(origin));

	if (event.request.method === 'OPTIONS') {
		return new Response(null, {
			status: 204,
			headers: allowed && origin ? buildApiCorsHeaders(origin) : undefined
		});
	}

	const response = await resolve(event);
	if (allowed && origin) {
		const headers = new Headers(response.headers);
		for (const [key, value] of Object.entries(buildApiCorsHeaders(origin))) {
			headers.set(key, value);
		}
		return new Response(response.body, {
			status: response.status,
			statusText: response.statusText,
			headers
		});
	}

	return response;
};

const appHandle = sequence(
	apiCorsHandle,
	configHandle,
	dbHandle,
	authHandle,
	adminHandle,
	visitorHandle,
	linkVisitorHandle
);

export const handle: Handle = async (input) => {
	try {
		return await appHandle(input);
	} catch (err) {
		// SvelteKit redirects / HTTP errors must propagate (e.g. /admin → login).
		if (isRedirect(err) || isHttpError(err)) throw err;
		console.error('Unhandled request error', err);
		const message = err instanceof Error ? err.message : String(err);
		return new Response(`Worker error: ${message}`, {
			status: 500,
			headers: { 'content-type': 'text/plain; charset=utf-8' }
		});
	}
};
