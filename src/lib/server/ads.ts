import type { Prisma } from '$lib/server/generated/prisma/client';
import db from '$lib/server/db';
import { IS_ACTIVE_JOB } from '$lib/server/jobs';
import { toAdDetail, toListAds, type AdDetail, type ListAd } from '$lib/server/ad-list-dto';
import { LIST_JOB_SELECT, toListJobs } from '$lib/server/job-list-dto';

const DEFAULT_PAGE_SIZE = 30;
const MAX_PAGE_SIZE = 100;
/** Hard cap so one newspaper ad cannot pull thousands of full job rows into the Worker. */
const MAX_JOBS_PER_AD = 200;

export const IS_ACTIVE_AD: Prisma.AdsWhereInput = { is_active: 1 };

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

/** List cards only — never select `ad_content` (can be huge) for browse/search. */
const adListSelect = {
	ad_slug: true,
	ad_code: true,
	ad_headline: true,
	vacancies: true,
	posted_by: true,
	last_date_to_apply: true,
	file_creation_date: true
} as const;

function buildAdSearchWhere(
	baseWhere: Prisma.AdsWhereInput,
	q: string
): Prisma.AdsWhereInput {
	return {
		AND: [
			baseWhere,
			{
				OR: [
					{ ad_headline: { contains: q, mode: 'insensitive' } },
					{ ad_code: { contains: q, mode: 'insensitive' } },
					{ ad_content: { contains: q, mode: 'insensitive' } }
				]
			}
		]
	};
}

export async function listAds(params: ReturnType<typeof parseAdListParams>): Promise<{
	ads: ListAd[];
	total: number;
	page: number;
	pageSize: number;
	totalPages: number;
}> {
	const baseWhere: Prisma.AdsWhereInput = params.show_expired ? {} : IS_ACTIVE_AD;
	const skip = (params.page - 1) * params.pageSize;
	const where = params.q ? buildAdSearchWhere(baseWhere, params.q) : baseWhere;

	// Always paginate in Postgres — never load all search matches (or ad_content) into the Worker.
	const [rows, total] = await Promise.all([
		db.ads.findMany({
			where,
			orderBy: [{ file_creation_date: 'desc' }, { ad_slug: 'asc' }],
			skip,
			take: params.pageSize,
			select: adListSelect
		}),
		db.ads.count({ where })
	]);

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

	const ad = await db.ads.findUnique({
		where: { ad_slug: key },
		select: {
			ad_slug: true,
			ad_code: true,
			ad_headline: true,
			vacancies: true,
			posted_by: true,
			last_date_to_apply: true,
			file_creation_date: true,
			ad_content: true,
			ad_full_text_summary: true,
			cloudflare_file_path: true,
			is_active: true
		}
	});

	if (!ad) return null;
	return toAdDetail(ad);
}

export async function listJobsForAd(ad: { ad_slug: string; ad_code?: string | null }) {
	const adSlug = ad.ad_slug?.trim();
	if (!adSlug) {
		return { jobs: [], total: 0 };
	}

	const linkOr: Prisma.JobPostingsWhereInput[] = [{ ad_slug: adSlug }];
	const adCode = ad.ad_code?.trim();
	if (adCode) {
		linkOr.push({ ad_code: adCode });
	}

	const where: Prisma.JobPostingsWhereInput = {
		AND: [IS_ACTIVE_JOB, { row_id: { not: null } }, { OR: linkOr }]
	};

	const [rawJobs, total] = await Promise.all([
		db.jobPostings.findMany({
			where,
			orderBy: [{ last_date_to_apply: { sort: 'asc', nulls: 'last' } }, { row_id: 'desc' }],
			take: MAX_JOBS_PER_AD,
			select: LIST_JOB_SELECT
		}),
		db.jobPostings.count({ where })
	]);

	const jobs = rawJobs.filter(
		(job): job is (typeof rawJobs)[number] & { row_id: number } => job.row_id != null
	);

	return {
		jobs: toListJobs(jobs),
		total
	};
}
