import db from '$lib/server/db';
import { IS_ACTIVE_JOB } from '$lib/server/jobs';
import { toDateKey } from '$lib/jobs-utils';
import type { TrendPoint } from '$lib/trends-types';
import type { Prisma } from '$lib/server/generated/prisma/client';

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

type EducationLevelRow = { label: string; count: number };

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

		const rows = await db.jobPostings.groupBy({
			by: ['ad_date'],
			where: {
				AND: [
					IS_ACTIVE_JOB,
					{
						ad_date: {
							gte: start,
							lte: today
						}
					}
				]
			},
			_count: { _all: true }
		});

		const byDate = new Map<string, number>();
		for (const row of rows) {
			const key = toDateKey(row.ad_date);
			if (key) byDate.set(key, row._count._all);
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

		const rows = await db.jobPostings.groupBy({
			by: ['last_date_to_apply'],
			where: {
				AND: [
					IS_ACTIVE_JOB,
					{
						last_date_to_apply: {
							gte: today,
							lte: end
						}
					}
				]
			},
			_count: { _all: true },
			orderBy: { last_date_to_apply: 'asc' }
		});

		return rows
			.map((row) => {
				const key = toDateKey(row.last_date_to_apply);
				if (!key) return null;
				return {
					label: formatDayMonthLabel(key),
					count: row._count._all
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
		const rows = await db.jobPostings.groupBy({
			by: ['grade_derived'],
			where: {
				AND: [IS_ACTIVE_JOB, { grade_derived: { not: null } }]
			},
			_count: { _all: true }
		});

		return rows
			.filter((row) => row.grade_derived?.trim())
			.map((row) => ({
				label: row.grade_derived!.trim(),
				count: row._count._all
			}))
			.sort((a, b) => a.label.localeCompare(b.label, 'en', { sensitivity: 'base', numeric: true }));
	});
}

/**
 * Active jobs counted by education_level after splitting comma-separated values.
 * Prisma cannot unnest/split multi-value strings in a groupBy, so this uses raw SQL
 * instead of loading thousands of rows into the Worker for JS aggregation (Error 1102).
 */
export async function getEducationLevelCounts(): Promise<TrendPoint[]> {
	return cachedTrend(educationLevelsCache, (e) => {
		educationLevelsCache = e;
	}, async () => {
		// Mirrors splitMultiValue: comma-split, trim, dedupe per job case-insensitively, then tally.
		const rows = await db.$queryRaw<EducationLevelRow[]>`
			SELECT
				MIN(part) AS label,
				COUNT(*)::int AS count
			FROM (
				SELECT DISTINCT ON (j.slug, lower(btrim(part.token)))
					j.slug,
					btrim(part.token) AS part
				FROM "JobPostings" j
				CROSS JOIN LATERAL unnest(string_to_array(j.education_level, ',')) AS part(token)
				WHERE j.is_active = 1
					AND j.education_level IS NOT NULL
					AND btrim(part.token) <> ''
				ORDER BY j.slug, lower(btrim(part.token)), btrim(part.token)
			) split
			GROUP BY lower(part)
			ORDER BY count DESC, label ASC
		`;

		return rows.map((row) => ({ label: row.label, count: row.count }));
	});
}

/** Active jobs counted by donor_name. */
export async function getDonorNameCounts(): Promise<TrendPoint[]> {
	return cachedTrend(donorsCache, (e) => {
		donorsCache = e;
	}, async () => {
		const rows = await db.jobPostings.groupBy({
			by: ['donor_name'],
			where: {
				AND: [IS_ACTIVE_JOB, { donor_name: { not: null } }]
			},
			_count: { _all: true },
			orderBy: { _count: { donor_name: 'desc' } },
			take: 50
		});

		return rows
			.filter((row) => row.donor_name?.trim())
			.map((row) => ({
				label: row.donor_name!.trim(),
				count: row._count._all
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
					const where: Prisma.JobPostingsWhereInput = {
						AND: [IS_ACTIVE_JOB, { [column]: 1 }]
					};
					data[i] = { label, count: await db.jobPostings.count({ where }) };
				}
			})
		);
		return data;
	});
}
