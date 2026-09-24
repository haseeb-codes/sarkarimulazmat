import { query } from '$lib/server/db';
import { ident } from '$lib/server/sql';
import { toDateKey } from '$lib/jobs-utils';
import type { TrendPoint } from '$lib/trends-types';
import { countActiveMultiValueParts } from '$lib/server/multi-value-counts';

export type { TrendPoint };

/** Trends change slowly — cache chart series briefly to avoid Worker CPU on every visit. */
const TRENDS_TTL_MS = 5 * 60 * 1000;

type CacheEntry = { data: TrendPoint[]; expiresAt: number };

let jobsPostedCache: CacheEntry | null = null;
let jobsExpiringCache: CacheEntry | null = null;
let gradeDerivedCache: CacheEntry | null = null;
let educationLevelsCache: CacheEntry | null = null;
let donorsCache: CacheEntry | null = null;
let domicileFlagsCache: CacheEntry | null = null;

const IS_ACTIVE_SQL = `${ident('is_active')} = 1`;

async function cachedTrend(
	entry: CacheEntry | null,
	set: (next: CacheEntry) => void,
	load: () => Promise<TrendPoint[]>
): Promise<TrendPoint[]> {
	const now = Date.now();
	if (entry && entry.expiresAt > now) return entry.data;
	const data = await load();
	set({ data, expiresAt: now + TRENDS_TTL_MS });
	return data;
}

/** Domicile flag columns requested for the trends domicile chart. */
const DOMICILE_FLAG_COLUMNS = [
	{ column: 'domicile_any', label: 'Any' },
	{ column: 'domicile_punjab', label: 'Punjab' },
	{ column: 'domicile_sindh', label: 'Sindh' },
	{ column: 'domicile_kpk', label: 'KPK' },
	{ column: 'domicile_balochistan', label: 'Balochistan' },
	{ column: 'domicile_ict', label: 'ICT' },
	{ column: 'domicile_ajk', label: 'AJK' },
	{ column: 'domicile_gb', label: 'GB' },
	{ column: 'domicile_fata', label: 'FATA' }
] as const;

function utcDateOnly(d: Date): Date {
	return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function addUtcDays(d: Date, days: number): Date {
	const next = new Date(d);
	next.setUTCDate(next.getUTCDate() + days);
	return next;
}

function formatShortDate(iso: string): string {
	const [y, m, day] = iso.split('-').map(Number);
	const date = new Date(Date.UTC(y, m - 1, day));
	return date.toLocaleDateString('en-PK', {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC'
	});
}

/** Day-month label without year, e.g. "01-Sep". */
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

/** Active jobs posted per day for the last 7 calendar days (UTC), including zero days. */
export async function getJobsPostedLast7Days(): Promise<TrendPoint[]> {
	return cachedTrend(jobsPostedCache, (e) => {
		jobsPostedCache = e;
	}, async () => {
		const today = utcDateOnly(new Date());
		const start = addUtcDays(today, -6);

		const rows = await query<{ ad_date: Date; count: number }>(
			`SELECT ${ident('ad_date')}, COUNT(*)::int AS count
			 FROM "JobPostings"
			 WHERE ${IS_ACTIVE_SQL}
			   AND ${ident('ad_date')} >= $1::date
			   AND ${ident('ad_date')} <= $2::date
			 GROUP BY ${ident('ad_date')}`,
			[start, today]
		);

		const byDate = new Map<string, number>();
		for (const row of rows) {
			const key = toDateKey(row.ad_date);
			if (key) byDate.set(key, row.count);
		}

		const points: TrendPoint[] = [];
		for (let i = 0; i < 7; i++) {
			const day = addUtcDays(start, i);
			const key = toDateKey(day)!;
			points.push({
				label: formatShortDate(key),
				count: byDate.get(key) ?? 0
			});
		}
		return points;
	});
}

/**
 * Active jobs grouped by last_date_to_apply (upcoming deadlines from today).
 * Caps to the next 45 days so the chart stays readable.
 */
export async function getJobsExpiringByDate(): Promise<TrendPoint[]> {
	return cachedTrend(jobsExpiringCache, (e) => {
		jobsExpiringCache = e;
	}, async () => {
		const today = utcDateOnly(new Date());
		const end = addUtcDays(today, 44);

		const rows = await query<{ last_date_to_apply: Date; count: number }>(
			`SELECT ${ident('last_date_to_apply')}, COUNT(*)::int AS count
			 FROM "JobPostings"
			 WHERE ${IS_ACTIVE_SQL}
			   AND ${ident('last_date_to_apply')} >= $1::date
			   AND ${ident('last_date_to_apply')} <= $2::date
			 GROUP BY ${ident('last_date_to_apply')}
			 ORDER BY ${ident('last_date_to_apply')} ASC`,
			[today, end]
		);

		return rows
			.map((row) => {
				const key = toDateKey(row.last_date_to_apply);
				if (!key) return null;
				return {
					label: formatDayMonthLabel(key),
					count: row.count
				};
			})
			.filter((p): p is TrendPoint => p != null);
	});
}

/** Active jobs counted by grade_derived, sorted by grade label. */
export async function getGradeDerivedCounts(): Promise<TrendPoint[]> {
	return cachedTrend(gradeDerivedCache, (e) => {
		gradeDerivedCache = e;
	}, async () => {
		const rows = await query<{ grade_derived: string | null; count: number }>(
			`SELECT ${ident('grade_derived')}, COUNT(*)::int AS count
			 FROM "JobPostings"
			 WHERE ${IS_ACTIVE_SQL}
			   AND ${ident('grade_derived')} IS NOT NULL
			 GROUP BY ${ident('grade_derived')}`
		);

		return rows
			.filter((row) => row.grade_derived?.trim())
			.map((row) => ({
				label: row.grade_derived!.trim(),
				count: row.count
			}))
			.sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base', numeric: true }));
	});
}

/**
 * Active jobs counted by education_level after splitting comma-separated values.
 */
export async function getEducationLevelCounts(): Promise<TrendPoint[]> {
	return cachedTrend(educationLevelsCache, (e) => {
		educationLevelsCache = e;
	}, async () => countActiveMultiValueParts('education_level'));
}

/** Active jobs counted by donor_name. */
export async function getDonorNameCounts(): Promise<TrendPoint[]> {
	return cachedTrend(donorsCache, (e) => {
		donorsCache = e;
	}, async () => {
		const rows = await query<{ donor_name: string | null; count: number }>(
			`SELECT ${ident('donor_name')}, COUNT(*)::int AS count
			 FROM "JobPostings"
			 WHERE ${IS_ACTIVE_SQL}
			   AND ${ident('donor_name')} IS NOT NULL
			 GROUP BY ${ident('donor_name')}
			 ORDER BY count DESC
			 LIMIT 50`
		);

		return rows
			.filter((row) => row.donor_name?.trim())
			.map((row) => ({
				label: row.donor_name!.trim(),
				count: row.count
			}));
	});
}

/**
 * Active jobs counted per domicile flag column where the flag equals 1.
 * Concurrency capped at 2 (same pattern as portal counts) to avoid connection stampede.
 */
export async function getDomicileFlagCounts(): Promise<TrendPoint[]> {
	return cachedTrend(domicileFlagsCache, (e) => {
		domicileFlagsCache = e;
	}, async () => {
		const data: TrendPoint[] = new Array(DOMICILE_FLAG_COLUMNS.length);
		const concurrency = 2;
		let next = 0;
		await Promise.all(
			Array.from({ length: Math.min(concurrency, DOMICILE_FLAG_COLUMNS.length) }, async () => {
				while (next < DOMICILE_FLAG_COLUMNS.length) {
					const i = next++;
					const { column, label } = DOMICILE_FLAG_COLUMNS[i]!;
					const rows = await query<{ count: number }>(
						`SELECT COUNT(*)::int AS count
						 FROM "JobPostings"
						 WHERE ${IS_ACTIVE_SQL} AND ${ident(column)} = 1`
					);
					data[i] = { label, count: Number(rows[0]?.count ?? 0) };
				}
			})
		);
		return data;
	});
}
