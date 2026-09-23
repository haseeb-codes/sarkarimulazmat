/**
 * Hot-path analytics writes via raw `pg` — avoids creating a Prisma client on
 * browse / infinite-scroll requests that only need visitor + search logging.
 */
import { execute, query } from '$lib/server/db';

function newId(): string {
	return crypto.randomUUID();
}

export async function upsertVisitor(visitorId: string, ipAddress: string | undefined): Promise<void> {
	await execute(
		`INSERT INTO visitors (id, first_seen_at, last_seen_at, visit_count, ip_address)
		 VALUES ($1, NOW(), NOW(), 1, $2)
		 ON CONFLICT (id) DO UPDATE SET
		   last_seen_at = NOW(),
		   visit_count = visitors.visit_count + 1,
		   ip_address = EXCLUDED.ip_address`,
		[visitorId, ipAddress ?? null]
	);
}

export async function insertPageView(data: {
	visitorId: string;
	ipAddress: string | undefined;
	path: string;
	query: string | null;
	referrer: string | null;
}): Promise<void> {
	await execute(
		`INSERT INTO page_views (id, visitor_id, ip_address, path, query, referrer, created_at)
		 VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
		[
			newId(),
			data.visitorId,
			data.ipAddress ?? null,
			data.path,
			data.query,
			data.referrer
		]
	);
}

export async function insertSearchLog(data: {
	visitorId: string | null;
	userId: string | null;
	ipAddress: string | null;
	path: string | null;
	userAgent: string | null;
	browser: string | null;
	browserVersion: string | null;
	os: string | null;
	deviceType: string | null;
	filters: unknown;
	resultCount: number;
}): Promise<void> {
	await execute(
		`INSERT INTO search_logs (
			id, visitor_id, user_id, filters, result_count, created_at,
			ip_address, path, user_agent, browser, browser_version, os, device_type
		) VALUES (
			$1, $2, $3, $4::jsonb, $5, NOW(),
			$6, $7, $8, $9, $10, $11, $12
		)`,
		[
			newId(),
			data.visitorId,
			data.userId,
			JSON.stringify(data.filters),
			data.resultCount,
			data.ipAddress,
			data.path,
			data.userAgent,
			data.browser,
			data.browserVersion,
			data.os,
			data.deviceType
		]
	);
}

/** Attach anonymous visitor activity to a signed-in user (no-op if already linked). */
export async function linkVisitorToUserRaw(visitorId: string, userId: string): Promise<void> {
	const rows = await query<{ user_id: string | null }>(
		`SELECT user_id FROM visitors WHERE id = $1`,
		[visitorId]
	);
	const visitor = rows[0];
	if (!visitor || visitor.user_id === userId) return;

	await execute(`UPDATE visitors SET user_id = $2 WHERE id = $1`, [visitorId, userId]);
	await execute(
		`UPDATE saved_searches SET user_id = $2 WHERE visitor_id = $1 AND user_id IS NULL`,
		[visitorId, userId]
	);
	await execute(
		`UPDATE search_logs SET user_id = $2 WHERE visitor_id = $1 AND user_id IS NULL`,
		[visitorId, userId]
	);
}
