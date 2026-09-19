import type { Handle } from '@sveltejs/kit';
import { redirect } from '@sveltejs/kit';
import { sequence } from '@sveltejs/kit/hooks';
import { env } from '$env/dynamic/private';
import { handle as authHandle } from './auth';
import db, { deferDb, resolveDatabaseUrl, withDb } from '$lib/server/db';
import { parseClientDevice, shouldSkipVisitorTracking } from '$lib/server/request-context';
import { linkVisitorToUser } from '$lib/server/user-profile';
import {
	isAdminLoginPath,
	isAdminPath,
	readAdminAuthenticated
} from '$lib/server/admin-auth';

const VISITOR_COOKIE = 'visitor_id';
const ONE_YEAR_S = 60 * 60 * 24 * 365;

function missingRuntimeConfig(): string[] {
	const missing: string[] = [];
	if (!env.AUTH_SECRET?.trim()) missing.push('AUTH_SECRET');
	if (!resolveDatabaseUrl()) missing.push('DATABASE_URL');
	return missing;
}

/** Fail fast with a readable page instead of Cloudflare Error 1101. */
const configHandle: Handle = async ({ event, resolve }) => {
	// Prefer platform bindings when SvelteKit private env is empty on Workers.
	const platformEnv = event.platform?.env;
	if (platformEnv?.DATABASE_URL && !env.DATABASE_URL) {
		// platform URL is passed into withDb below; no copy needed here.
	}

	const connectionString =
		platformEnv?.HYPERDRIVE?.connectionString ||
		platformEnv?.DATABASE_URL ||
		resolveDatabaseUrl();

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
 * Prefer Cloudflare platform bindings (Hyperdrive / secret) when present,
 * then fall back to SvelteKit private env. Flush deferred DB work before return.
 */
const dbHandle: Handle = async ({ event, resolve }) => {
	const connectionString =
		event.platform?.env?.HYPERDRIVE?.connectionString ||
		event.platform?.env?.DATABASE_URL ||
		undefined;
	return withDb(async () => resolve(event), connectionString);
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

		try {
			deferDb(
				db.visitor.create({
					data: { id: visitorId, ip_address: ip }
				})
			);
		} catch (err) {
			console.error('visitor create skipped', err);
		}
	} else {
		try {
			deferDb(
				db.visitor.update({
					where: { id: visitorId },
					data: {
						last_seen: new Date(),
						visit_count: { increment: 1 },
						ip_address: ip
					}
				})
			);
		} catch (err) {
			console.error('visitor update skipped', err);
		}
	}

	event.locals.visitorId = visitorId;

	try {
		deferDb(
			db.pageView.create({
				data: {
					visitor_id: visitorId,
					ip_address: ip,
					path: event.url.pathname,
					query: event.url.search || null,
					referrer: event.request.headers.get('referer') || null
				}
			})
		);
	} catch (err) {
		console.error('pageView create skipped', err);
	}

	return resolve(event);
};

const linkVisitorHandle: Handle = async ({ event, resolve }) => {
	const session = await event.locals.auth();
	if (session?.user?.id) {
		event.locals.userId = session.user.id;
	}
	if (session?.user?.id && event.locals.visitorId && !isAdminPath(event.url.pathname)) {
		try {
			deferDb(linkVisitorToUser(event.locals.visitorId, session.user.id));
		} catch (err) {
			console.error('linkVisitor skipped', err);
		}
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
		console.error('Unhandled request error', err);
		const message = err instanceof Error ? err.message : String(err);
		return new Response(`Worker error: ${message}`, {
			status: 500,
			headers: { 'content-type': 'text/plain; charset=utf-8' }
		});
	}
};
