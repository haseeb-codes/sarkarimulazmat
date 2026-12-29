import { query } from '$lib/server/db';
import type { TrendPoint } from '$lib/trends-types';
import type { AdminEmailRow, AdminOverview } from '$lib/admin-types';

export type { AdminEmailRow, AdminOverview };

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

async function dailyCounts(table: 'user_profiles', days: number): Promise<TrendPoint[]> {
	const today = utcDateOnly(new Date());
	const start = addUtcDays(today, -(days - 1));

	const rows = await query<DayCountRow>(
		`SELECT (created_at AT TIME ZONE 'UTC')::date AS day, COUNT(*)::int AS count
		 FROM ${table}
		 WHERE created_at >= $1
		 GROUP BY 1
		 ORDER BY 1`,
		[start]
	);

	return fillDailySeries(start, today, rows);
}

export async function getAdminOverview(): Promise<AdminOverview> {
	const [users, emails, jobInterests, categoryPages, ads, emailSubscribedUsers] =
		await Promise.all([
			query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM user_profiles`),
			query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM emails`),
			query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM user_job_interests`),
			query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM category_pages`),
			query<{ count: number }>(`SELECT COUNT(*)::int AS count FROM "Ads"`),
			query<{ count: number }>(
				`SELECT COUNT(*)::int AS count FROM user_profiles WHERE email_subscribed = true`
			)
		]);

	return {
		users: Number(users[0]?.count ?? 0),
		emails: Number(emails[0]?.count ?? 0),
		jobInterests: Number(jobInterests[0]?.count ?? 0),
		categoryPages: Number(categoryPages[0]?.count ?? 0),
		ads: Number(ads[0]?.count ?? 0),
		emailSubscribedUsers: Number(emailSubscribedUsers[0]?.count ?? 0)
	};
}

export function getNewUsersLast30Days(): Promise<TrendPoint[]> {
	return dailyCounts('user_profiles', 30);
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

export async function getRecentEmails(limit = 25): Promise<AdminEmailRow[]> {
	return query<AdminEmailRow>(
		`SELECT id, name, email, contact, message, created_at
		 FROM emails
		 ORDER BY created_at DESC
		 LIMIT $1`,
		[limit]
	);
}
