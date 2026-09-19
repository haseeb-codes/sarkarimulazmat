import type { Handle } from '@sveltejs/kit';
import { redirect } from '@sveltejs/kit';
import { sequence } from '@sveltejs/kit/hooks';
import { handle as authHandle } from './auth';
import db, { deferDb, withDb } from '$lib/server/db';
import { parseClientDevice, shouldSkipVisitorTracking } from '$lib/server/request-context';
import { linkVisitorToUser } from '$lib/server/user-profile';
import {
	isAdminLoginPath,
	isAdminPath,
	readAdminAuthenticated
} from '$lib/server/admin-auth';

const VISITOR_COOKIE = 'visitor_id';
const ONE_YEAR_S = 60 * 60 * 24 * 365;

/**
 * Prefer Cloudflare platform bindings (Hyperdrive / secret) when present,
 * then fall back to SvelteKit private env. Flush deferred DB work before return.
 */
const dbHandle: Handle = async ({ event, resolve }) => {
	const connectionString =
		event.platform?.env?.HYPERDRIVE?.connectionString ||
		event.platform?.env?.DATABASE_URL ||
		undefined;
	return withDb(() => resolve(event), connectionString);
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
		// Do not mint visitor cookies or write analytics rows for bots / non-page paths.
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

		deferDb(
			db.visitor.create({
				data: { id: visitorId, ip_address: ip }
			})
		);
	} else {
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
	}

	event.locals.visitorId = visitorId;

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

	return resolve(event);
};

const linkVisitorHandle: Handle = async ({ event, resolve }) => {
	const session = await event.locals.auth();
	if (session?.user?.id) {
		event.locals.userId = session.user.id;
	}
	if (session?.user?.id && event.locals.visitorId && !isAdminPath(event.url.pathname)) {
		deferDb(linkVisitorToUser(event.locals.visitorId, session.user.id));
	}
	return resolve(event);
};

export const handle = sequence(dbHandle, authHandle, adminHandle, visitorHandle, linkVisitorHandle);
