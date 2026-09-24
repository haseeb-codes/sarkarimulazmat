import { query } from '$lib/server/db';
import type { TrendPoint } from '$lib/trends-types';
import type { AdminEmailRow, AdminOverview, AdminSearchRow } from '$lib/admin-types';
import {
	describeSearchLogFilters,
	searchLogFiltersToParams,
	searchLogHref,
	searchLogKeyword,
	searchLogParamEntries
} from '$lib/admin-search-filters';
import { repairDegreeAreasHtmlCorruption } from '$lib/jobs-utils';

export type { AdminEmailRow, AdminOverview, AdminSearchRow };

type DayCountRow = {
	day: Date;
	count: number;
};

function utcDateOnly(d: Date): Date {
	return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function addUtcDays(d: Date, days: number): Date {
	const next = new Date(d);
	next.setUTCDate(next.getUTCDate() + days);
	return next;
}

function toDateKey(d: Date): string {
	return d.toISOString().slice(0, 10);
}

function formatDayMonthLabel(iso: string): string {
	const [, m, day] = iso.split('-').map(Number);
	const months = [
		'Jan',
		'Feb',
		'Mar',
		'Apr',
		'May',
		'Jun',
		'Jul',
		'Aug',
		'Sep',
		'Oct',
		'Nov',
		'Dec'
	] as const;
	return `${String(day).padStart(2, '0')}-${months[m - 1]}`;
}

function fillDailySeries(start: Date, end: Date, rows: DayCountRow[]): TrendPoint[] {
	const byDay = new Map<string, number>();
	for (const row of rows) {
		const key = toDateKey(utcDateOnly(new Date(row.day)));
		byDay.set(key, Number(row.count) || 0);
	}

	const points: TrendPoint[] = [];
	for (let d = new Date(start); d <= end; d = addUtcDays(d, 1)) {
		const key = toDateKey(d);
		points.push({
			label: formatDayMonthLabel(key),
			count: byDay.get(key) ?? 0
		});
	}
	return points;
}

function labelOrUnknown(value: string | null | undefined): string {
	const trimmed = value?.trim();
	return trimmed ? trimmed : 'Unknown';
}

function groupCountToPoints(
	rows: Array<{ key: string | null; count: number }>,
	limit = 12
): TrendPoint[] {
	return rows
		.map((row) => ({ label: labelOrUnknown(row.key), count: row.count }))
		.sort((a, b) => b.count - a.count)
		.slice(0, limit);
}

async function dailyCounts(
	table: 'page_views' | 'search_logs' | 'user_profiles' | 'visitors',
	days: number
): Promise<TrendPoint[]> {
	const today = utcDateOnly(new Date());
	const start = addUtcDays(today, -(days - 1));

	const dateColumn = table === 'visitors' ? 'first_seen_at' : 'created_at';
	const rows = await query<DayCountRow>(
		`SELECT (${dateColumn} AT TIME ZONE 'UTC')::date AS day, COUNT(*)::int AS count
		 FROM ${table}
		 WHERE ${dateColumn} >= $1
		 GROUP BY 1
		 ORDER BY 1`,
		[start]
	);

	return fillDailySeries(start, today, rows);
}

export async function getAdminOverview(): Promise<AdminOverview> {
	const [
		users,
		visitors,
		pageViews,
		searches,
		emails,
		savedSearches,
		jobInterests,
		categoryPages,
		ads,
		emailSubscribedUsers,
		linkedVisitors
	] = await Promise.all([
		query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM user_profiles`),
		query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM visitors`),
		query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM page_views`),
		query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM search_logs`),
		query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM emails`),
		query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM saved_searches`),
		query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM user_job_interests`),
		query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM category_pages`),
		query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM "Ads"`),
		query<{ count: number }>(
			`SELECT COUNT(*)::int AS count FROM user_profiles WHERE email_subscribed = true`
		),
		query<{ count: number }>(
			`SELECT COUNT(*)::int AS count FROM visitors WHERE user_id IS NOT NULL`
		)
	]);

	return {
		users: Number(users[0]?.count ?? 0),
		visitors: Number(visitors[0]?.count ?? 0),
		pageViews: Number(pageViews[0]?.count ?? 0),
		searches: Number(searches[0]?.count ?? 0),
		emails: Number(emails[0]?.count ?? 0),
		savedSearches: Number(savedSearches[0]?.count ?? 0),
		jobInterests: Number(jobInterests[0]?.count ?? 0),
		categoryPages: Number(categoryPages[0]?.count ?? 0),
		ads: Number(ads[0]?.count ?? 0),
		emailSubscribedUsers: Number(emailSubscribedUsers[0]?.count ?? 0),
		linkedVisitors: Number(linkedVisitors[0]?.count ?? 0)
	};
}

export function getPageViewsLast14Days(): Promise<TrendPoint[]> {
	return dailyCounts('page_views', 14);
}

/** Distinct non-null IP addresses seen in page views per UTC day. */
export async function getUniqueIpsLast14Days(): Promise<TrendPoint[]> {
	const today = utcDateOnly(new Date());
	const start = addUtcDays(today, -13);

	const rows = await query<DayCountRow>(
		`SELECT (created_at AT TIME ZONE 'UTC')::date AS day,
			COUNT(DISTINCT ip_address)::int AS count
		 FROM page_views
		 WHERE created_at >= $1
			AND ip_address IS NOT NULL
		 GROUP BY 1
		 ORDER BY 1`,
		[start]
	);

	return fillDailySeries(start, today, rows);
}

export function getSearchesLast14Days(): Promise<TrendPoint[]> {
	return dailyCounts('search_logs', 14);
}

export function getNewUsersLast30Days(): Promise<TrendPoint[]> {
	return dailyCounts('user_profiles', 30);
}

export function getNewVisitorsLast30Days(): Promise<TrendPoint[]> {
	return dailyCounts('visitors', 30);
}

export async function getTopPaths(limit = 15): Promise<TrendPoint[]> {
	const rows = await query<{ path: string; count: number }>(
		`SELECT path, COUNT(*)::int AS count
		 FROM page_views
		 GROUP BY path
		 ORDER BY count DESC
		 LIMIT $1`,
		[limit]
	);

	return rows.map((row) => ({
		label: row.path.length > 40 ? `${row.path.slice(0, 37)}…` : row.path,
		count: row.count
	}));
}

export async function getDeviceTypeCounts(): Promise<TrendPoint[]> {
	const rows = await query<{ key: string | null; count: number }>(
		`SELECT device_type AS key, COUNT(*)::int AS count
		 FROM search_logs
		 GROUP BY device_type`
	);
	return groupCountToPoints(rows);
}

export async function getBrowserCounts(): Promise<TrendPoint[]> {
	const rows = await query<{ key: string | null; count: number }>(
		`SELECT browser AS key, COUNT(*)::int AS count
		 FROM search_logs
		 GROUP BY browser`
	);
	return groupCountToPoints(rows);
}

export async function getOsCounts(): Promise<TrendPoint[]> {
	const rows = await query<{ key: string | null; count: number }>(
		`SELECT os AS key, COUNT(*)::int AS count
		 FROM search_logs
		 GROUP BY os`
	);
	return groupCountToPoints(rows);
}

export async function getGenderCounts(): Promise<TrendPoint[]> {
	const rows = await query<{ key: string | null; count: number }>(
		`SELECT gender AS key, COUNT(*)::int AS count
		 FROM user_profiles
		 GROUP BY gender`
	);
	return groupCountToPoints(rows);
}

export async function getDegreeCounts(): Promise<TrendPoint[]> {
	const rows = await query<{ key: string | null; count: number }>(
		`SELECT highest_degree AS key, COUNT(*)::int AS count
		 FROM user_profiles
		 GROUP BY highest_degree`
	);
	return groupCountToPoints(rows);
}

export async function getReligionCounts(): Promise<TrendPoint[]> {
	const rows = await query<{ key: string | null; count: number }>(
		`SELECT religion AS key, COUNT(*)::int AS count
		 FROM user_profiles
		 GROUP BY religion`
	);
	return groupCountToPoints(rows);
}

export async function getTopJobInterestKeywords(limit = 15): Promise<TrendPoint[]> {
	const rows = await query<{ keyword: string; count: number }>(
		`SELECT keyword, COUNT(*)::int AS count
		 FROM user_job_interests
		 GROUP BY keyword
		 ORDER BY count DESC
		 LIMIT $1`,
		[limit]
	);

	return rows.map((row) => ({
		label: row.keyword,
		count: row.count
	}));
}

const SEARCH_LOG_SAMPLE_TTL_MS = 60 * 1000;
const SEARCH_LOG_SAMPLE_SIZE = 2000;
let searchLogFiltersCache: { rows: { filters: unknown }[]; expiresAt: number } | null = null;

/** One shared sample for admin filter-chip rollups — chip taxonomy lives in app JS. */
async function loadRecentSearchLogFilters(): Promise<{ filters: unknown }[]> {
	const now = Date.now();
	if (searchLogFiltersCache && searchLogFiltersCache.expiresAt > now) {
		return searchLogFiltersCache.rows;
	}
	const rows = await query<{ filters: unknown }>(
		`SELECT filters FROM search_logs
		 ORDER BY created_at DESC
		 LIMIT $1`,
		[SEARCH_LOG_SAMPLE_SIZE]
	);
	searchLogFiltersCache = { rows, expiresAt: now + SEARCH_LOG_SAMPLE_TTL_MS };
	return rows;
}

/**
 * Keyword frequency from recent search logs.
 * Aggregated in Postgres — grouping JSON text fields.
 */
export async function getSearchKeywordCounts(limit = 15): Promise<TrendPoint[]> {
	const rows = await query<{ label: string; count: number }>(
		`SELECT MIN(kw) AS label, COUNT(*)::int AS count
		 FROM (
			SELECT NULLIF(
				btrim(COALESCE(filters->>'q', filters->>'keyword')),
				''
			) AS kw
			FROM search_logs
			ORDER BY created_at DESC
			LIMIT $1
		) recent
		 WHERE kw IS NOT NULL
		 GROUP BY lower(kw)
		 ORDER BY count DESC, label ASC
		 LIMIT $2`,
		[SEARCH_LOG_SAMPLE_SIZE, limit]
	);
	return rows.map((row) => ({ label: row.label, count: row.count }));
}

/** How often each filter category appears across recent search logs. */
export async function getAppliedFilterCategoryCounts(limit = 15): Promise<TrendPoint[]> {
	const recent = await loadRecentSearchLogFilters();

	const counts = new Map<string, number>();
	for (const row of recent) {
		const chips = describeSearchLogFilters(row.filters);
		const seen = new Set<string>();
		for (const chip of chips) {
			if (seen.has(chip.category)) continue;
			seen.add(chip.category);
			counts.set(chip.category, (counts.get(chip.category) ?? 0) + 1);
		}
	}

	return [...counts.entries()]
		.map(([label, count]) => ({ label, count }))
		.sort((a, b) => b.count - a.count)
		.slice(0, limit);
}

/** Most common concrete filter values (chip labels) across recent searches. */
export async function getTopAppliedFilterValues(limit = 15): Promise<TrendPoint[]> {
	const recent = await loadRecentSearchLogFilters();

	const counts = new Map<string, number>();
	for (const row of recent) {
		for (const chip of describeSearchLogFilters(row.filters)) {
			counts.set(chip.label, (counts.get(chip.label) ?? 0) + 1);
		}
	}

	return [...counts.entries()]
		.map(([label, count]) => ({ label, count }))
		.sort((a, b) => b.count - a.count)
		.slice(0, limit);
}

export async function getRecentEmails(limit = 25): Promise<AdminEmailRow[]> {
	return query<AdminEmailRow>(
		`SELECT id, name, email, contact, message, created_at
		 FROM emails
		 ORDER BY created_at DESC
		 LIMIT $1`,
		[limit]
	);
}

type SearchLogRow = {
	id: string;
	result_count: number;
	path: string | null;
	ip_address: string | null;
	device_type: string | null;
	browser: string | null;
	browser_version: string | null;
	os: string | null;
	created_at: Date;
	filters: unknown;
};

export async function getRecentSearches(limit = 40): Promise<AdminSearchRow[]> {
	const rows = await query<SearchLogRow>(
		`SELECT id, result_count, path, ip_address, device_type, browser,
			browser_version, os, created_at, filters
		 FROM search_logs
		 ORDER BY created_at DESC
		 LIMIT $1`,
		[limit]
	);

	return rows.map((row) => {
		const filterChips = describeSearchLogFilters(row.filters);
		const params = searchLogFiltersToParams(row.filters);
		const path = row.path ? repairDegreeAreasHtmlCorruption(row.path) : null;
		const href = searchLogHref(row.path, row.filters);
		const paramEntries = searchLogParamEntries(row.path, row.filters);

		return {
			id: row.id,
			result_count: row.result_count,
			path,
			href,
			params: paramEntries,
			ip_address: row.ip_address,
			device_type: row.device_type,
			browser: row.browser,
			browser_version: row.browser_version,
			os: row.os,
			created_at: row.created_at,
			keyword: searchLogKeyword(row.filters),
			sort: params.sort ?? null,
			filters: filterChips,
			filter_count: Math.max(filterChips.length, paramEntries.length)
		};
	});
}
