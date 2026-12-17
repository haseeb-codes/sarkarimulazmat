import { query } from '$lib/server/db';
import { ident, ilikeContains, SqlBuilder } from '$lib/server/sql';
import { toAdDetail, toListAds, type AdDetail, type ListAd } from '$lib/server/ad-list-dto';
import { toListJobs } from '$lib/server/job-list-dto';
import { LIST_JOB_SQL_COLUMNS } from '$lib/server/job-where-sql';

const DEFAULT_PAGE_SIZE = 30;
const MAX_PAGE_SIZE = 100;
/** Hard cap so one newspaper ad cannot pull thousands of full job rows into the Worker. */
const MAX_JOBS_PER_AD = 200;

/** SQL fragment: active ads only (`is_active = 1`). */
export const IS_ACTIVE_AD_SQL = `${ident('is_active')} = 1`;

const AD_LIST_COLUMNS = [
	'ad_slug',
	'ad_code',
	'ad_headline',
	'vacancies',
	'posted_by',
	'last_date_to_apply',
	'file_creation_date',
	'cloudflare_file_path'
]
	.map(ident)
	.join(', ');

type AdListRow = {
	ad_slug: string;
	ad_code: string | null;
	ad_headline: string | null;
	vacancies: number | null;
	posted_by: string | null;
	last_date_to_apply: Date | null;
	file_creation_date: Date | null;
	cloudflare_file_path: string | null;
};

type AdDetailRow = AdListRow & {
	ad_content: string | null;
	ad_full_text_summary: string | null;
	is_active: number | null;
};

function parsePositiveInt(value: string | null | undefined, fallback: number, max?: number): number {
	const n = Number(value);
	if (!Number.isInteger(n) || n < 1) return fallback;
	if (max != null && n > max) return max;
	return n;
}

export function parseAdListParams(url: URL) {
	const q = url.searchParams.get('q')?.trim() ?? '';
	return {
		page: parsePositiveInt(url.searchParams.get('page'), 1),
		pageSize: parsePositiveInt(url.searchParams.get('pageSize'), DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE),
		show_expired: url.searchParams.get('show_expired') === '1',
		q: q || null
	};
}

const AD_SEARCH_COLUMNS = [
	'ad_headline',
	'posted_by',
	'ad_code',
	'ad_full_text_summary',
	'ad_content',
	'ad_slug'
] as const;

function buildAdWhereSql(params: ReturnType<typeof parseAdListParams>): {
	whereSql: string;
	sqlParams: unknown[];
} {
	const b = new SqlBuilder();
	if (params.q) {
		const tokens = params.q
			.split(/\s+/)
			.map((t) => t.trim())
			.filter(Boolean)
			.slice(0, 8);
		for (const token of tokens) {
			b.and(b.or(AD_SEARCH_COLUMNS.map((col) => ilikeContains(ident(col), token, b))));
		}
	}
	return { whereSql: b.whereSql, sqlParams: b.params };
}

export async function listAds(params: ReturnType<typeof parseAdListParams>): Promise<{
	ads: ListAd[];
	total: number;
	page: number;
	pageSize: number;
	totalPages: number;
}> {
	const skip = (params.page - 1) * params.pageSize;
	const { whereSql, sqlParams } = buildAdWhereSql(params);

	const countParams = [...sqlParams];
	const listParams = [...sqlParams, params.pageSize, skip];
	const limitPh = `$${listParams.length - 1}`;
	const offsetPh = `$${listParams.length}`;

	const [rows, countRows] = await Promise.all([
		query<AdListRow>(
			`SELECT ${AD_LIST_COLUMNS}
			 FROM "Ads"
			 ${whereSql}
			 ORDER BY ${ident('file_creation_date')} DESC NULLS LAST, ${ident('ad_slug')} ASC
			 LIMIT ${limitPh} OFFSET ${offsetPh}`,
			listParams
		),
		query<{ count: number }>(
			`SELECT COUNT(*)::int AS count FROM "Ads" ${whereSql}`,
			countParams
		)
	]);

	const total = Number(countRows[0]?.count ?? 0);
	return {
		ads: toListAds(rows),
		total,
		page: params.page,
		pageSize: params.pageSize,
		totalPages: Math.max(1, Math.ceil(total / params.pageSize))
	};
}

export async function getAdBySlug(adSlug: string): Promise<AdDetail | null> {
	const key = adSlug.trim();
	if (!key) return null;

	const rows = await query<AdDetailRow>(
		`SELECT ${AD_LIST_COLUMNS},
			${ident('ad_content')}, ${ident('ad_full_text_summary')},
			${ident('is_active')}
		 FROM "Ads"
		 WHERE ${ident('ad_slug')} = $1`,
		[key]
	);

	const ad = rows[0];
	if (!ad) return null;
	return toAdDetail(ad);
}

export async function listJobsForAd(ad: { ad_slug: string; ad_code?: string | null }) {
	const adSlug = ad.ad_slug?.trim();
	if (!adSlug) {
		return { jobs: [], total: 0 };
	}

	const b = new SqlBuilder();
	b.and(`${ident('is_active')} = 1`);
	b.and(`${ident('row_id')} IS NOT NULL`);

	const linkParts = [`${ident('ad_slug')} = ${b.param(adSlug)}`];
	const adCode = ad.ad_code?.trim();
	if (adCode) {
		linkParts.push(`${ident('ad_code')} = ${b.param(adCode)}`);
	}
	b.and(b.or(linkParts));

	const { whereSql, params } = { whereSql: b.whereSql, params: b.params };
	const listParams = [...params, MAX_JOBS_PER_AD];
	const limitPh = `$${listParams.length}`;

	const [rawJobs, countRows] = await Promise.all([
		query<Record<string, unknown>>(
			`SELECT ${LIST_JOB_SQL_COLUMNS}
			 FROM "JobPostings"
			 ${whereSql}
			 ORDER BY ${ident('last_date_to_apply')} ASC NULLS LAST, ${ident('row_id')} DESC
			 LIMIT ${limitPh}`,
			listParams
		),
		query<{ count: number }>(
			`SELECT COUNT(*)::int AS count FROM "JobPostings" ${whereSql}`,
			params
		)
	]);

	const jobs = rawJobs.filter(
		(job): job is Record<string, unknown> & { row_id: number; slug: string } =>
			job.row_id != null && typeof job.slug === 'string'
	);

	return {
		jobs: toListJobs(jobs as unknown as Parameters<typeof toListJobs>[0]),
		total: Number(countRows[0]?.count ?? 0)
	};
}
