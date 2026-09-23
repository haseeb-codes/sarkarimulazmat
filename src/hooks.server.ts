import type { Handle } from '@sveltejs/kit';
import { isHttpError, isRedirect, redirect } from '@sveltejs/kit';
import { sequence } from '@sveltejs/kit/hooks';
import { env } from '$env/dynamic/private';
import { handle as authHandle } from './auth';
import db, { bindDatabaseUrl, deferDb, resolveDatabaseUrl, withDb } from '$lib/server/db';
import { parseClientDevice, shouldSkipVisitorTracking } from '$lib/server/request-context';
import { linkVisitorToUser } from '$lib/server/user-profile';
import {
	isAdminLoginPath,
	isAdminPath,
	readAdminAuthenticated
} from '$lib/server/admin-auth';

const VISITOR_COOKIE = 'visitor_id';
const ONE_YEAR_S = 60 * 60 * 24 * 365;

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
	return withDb(() => resolve(event), connectionString, platformWaitUntil(event));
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

	// Upsert so cookies from a previous DB (e.g. after migrating to Neon) still work.
	// Keep visitor + page view in one task so the FK parent exists before the child row.
	const path = event.url.pathname;
	const query = event.url.search || null;
	const referrer = event.request.headers.get('referer') || null;
	deferDb(async () => {
		await db.visitor.upsert({
			where: { id: visitorId },
			create: { id: visitorId, ip_address: ip },
			update: {
				last_seen: new Date(),
				visit_count: { increment: 1 },
				ip_address: ip
			}
		});
		await db.pageView.create({
			data: {
				visitor_id: visitorId,
				ip_address: ip,
				path,
				query,
				referrer
			}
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
		deferDb(() => linkVisitorToUser(visitorId, userId));
	}
	return resolve(event);
};

const appHandle = sequence(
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
