import { query } from '$lib/server/db';
import { withEdgeCache } from '$lib/server/edge-cache';
import {
	getJobCategoryTags,
	HOME_PAGE_TAG_LABELS,
	HOME_PAGE_TAG_SLUGS,
	JOB_CATEGORY_COLUMNS,
	type JobCategoryPageDef
} from '$lib/job-category-pages';
import { toListJobs, type ListJob } from '$lib/server/job-list-dto';
import { LIST_JOB_SQL_COLUMNS } from '$lib/server/job-where-sql';
import {
	ident,
	ilikeContains,
	ilikeEndsWith,
	ilikeEquals,
	ilikeStartsWith,
	SqlBuilder
} from '$lib/server/sql';
import { toDateKey } from '$lib/jobs-utils';

export type TagJobCount = {
	slug: string;
	label: string;
	count: number;
};

const TOP_TAGS_TTL_MS = 5 * 60 * 1000;
let topTagsCache: { data: TagJobCount[]; expiresAt: number } | null = null;

/** Safety cap if a caller forgets pagination — never load an unbounded category into the Worker. */
const MAX_UNPAGED_CATEGORY_JOBS = 100;

const CATEGORY_COLUMN_SET = new Set<string>(JOB_CATEGORY_COLUMNS);

function startOfTodayUtc(): Date {
	const today = new Date();
	today.setUTCHours(0, 0, 0, 0);
	return today;
}

function dateFromKey(dateKey: string): Date {
	return new Date(`${dateKey}T00:00:00.000Z`);
}

/** Approximate word-boundary matching for short tokens like "HR". */
function fieldContainsTerm(column: string, term: string, b: SqlBuilder): string[] {
	const col = ident(column);
	if (term.length <= 2) {
		return [
			ilikeEquals(col, term, b),
			ilikeStartsWith(col, `${term} `, b),
			ilikeStartsWith(col, `${term}/`, b),
			ilikeStartsWith(col, `${term}-`, b),
			ilikeEndsWith(col, ` ${term}`, b),
			ilikeContains(col, ` ${term} `, b),
			ilikeContains(col, ` ${term}/`, b),
			ilikeContains(col, ` ${term},`, b),
			ilikeContains(col, ` ${term}-`, b),
			ilikeContains(col, `/${term}`, b),
			ilikeContains(col, `(${term}`, b),
			ilikeContains(col, `-${term}`, b),
			ilikeContains(col, `${term}-`, b)
		];
	}
	return [ilikeContains(col, term, b)];
}

export type JobCategoryFilter = Pick<
	JobCategoryPageDef,
	| 'column'
	| 'degree_area_terms'
	| 'title_terms'
	| 'title_exclude_terms'
	| 'degrees_terms'
	| 'education_level_terms'
	| 'latest_posted_day'
	| 'closing_soon_within_days'
	| 'transgender_applicable'
>;

export type JobCategoryWhereOpts = {
	/** When set on closing-soon, replace the N-day window with this exact deadline. */
	closing_on?: string | null;
};

function categoryMatchSql(category: JobCategoryFilter, b: SqlBuilder): string | null {
	const parts: string[] = [];
	if (category.degree_area_terms?.length) {
		parts.push(
			b.or(category.degree_area_terms.flatMap((t) => fieldContainsTerm('degree_area', t, b)))
		);
	}
	if (category.title_terms?.length) {
		parts.push(b.or(category.title_terms.flatMap((t) => fieldContainsTerm('title', t, b))));
	}
	if (category.degrees_terms?.length) {
		parts.push(
			b.or(category.degrees_terms.map((t) => ilikeContains(ident('degrees'), t, b)))
		);
	}
	if (category.education_level_terms?.length) {
		parts.push(
			b.or(
				category.education_level_terms.map((t) =>
					ilikeContains(ident('education_level'), t, b)
				)
			)
		);
	}
	if (category.transgender_applicable) {
		parts.push(ilikeContains(ident('gender'), 'Transgender', b));
	}
	if (category.column && CATEGORY_COLUMN_SET.has(category.column)) {
		parts.push(`${ident(category.column)} = 1`);
	}
	if (!parts.length) return null;
	return parts.length === 1 ? parts[0]! : b.or(parts);
}

function activeNonExpiredSql(b: SqlBuilder): void {
	const startOfToday = startOfTodayUtc();
	b.and(`${ident('is_active')} = 1`);
	b.and(`${ident('row_id')} IS NOT NULL`);
	b.and(
		b.or([
			`${ident('last_date_to_apply')} IS NULL`,
			`${ident('last_date_to_apply')} >= ${b.param(startOfToday)}::date`
		])
	);
}

function closingSoonSql(withinDays: number, b: SqlBuilder): string {
	const startOfToday = startOfTodayUtc();
	const endOfWindow = new Date(startOfToday);
	endOfWindow.setUTCDate(endOfWindow.getUTCDate() + withinDays);
	return `${ident('last_date_to_apply')} >= ${b.param(startOfToday)}::date AND ${ident('last_date_to_apply')} <= ${b.param(endOfWindow)}::date`;
}

function closingOnExactSql(dateKey: string, b: SqlBuilder): string {
	return `${ident('last_date_to_apply')} = ${b.param(dateFromKey(dateKey))}::date`;
}

function resolveClosingSoonSql(
	withinDays: number,
	closingOn: string | null | undefined,
	b: SqlBuilder
): string {
	const dateKey = closingOn ? toDateKey(closingOn) : null;
	return dateKey ? closingOnExactSql(dateKey, b) : closingSoonSql(withinDays, b);
}

function latestPostedDaySql(dateKey: string, b: SqlBuilder): string {
	const day = dateFromKey(dateKey);
	return b.or([
		`${ident('ad_date')} = ${b.param(day)}::date`,
		`${ident('file_creation_date')} = ${b.param(day)}::date`
	]);
}

function titleExcludeSql(terms: string[], b: SqlBuilder): string {
	const excludes = terms.map((t) => ilikeContains(ident('title'), t, b));
	return `NOT ${b.or(excludes)}`;
}

/** Today if any active jobs were posted/updated today; otherwise the latest such day. */
export async function resolveLatestPostedDay(): Promise<string | null> {
	const startOfToday = startOfTodayUtc();
	const todayKey = startOfToday.toISOString().slice(0, 10);

	const base = new SqlBuilder();
	activeNonExpiredSql(base);
	const baseWhere = base.whereSql;
	const baseParams = [...base.params];

	const todayB = new SqlBuilder();
	// Re-bind the same base clauses with fresh params, then add today OR.
	activeNonExpiredSql(todayB);
	todayB.and(
		todayB.or([
			`${ident('ad_date')} = ${todayB.param(startOfToday)}::date`,
			`${ident('file_creation_date')} = ${todayB.param(startOfToday)}::date`
		])
	);

	const todayRows = await query<{ count: number }>(
		`SELECT COUNT(*)::int AS count FROM "JobPostings" ${todayB.whereSql}`,
		todayB.params
	);
	if (Number(todayRows[0]?.count ?? 0) > 0) return todayKey;

	const [latestAd, latestFile] = await Promise.all([
		query<{ ad_date: Date | null }>(
			`SELECT ${ident('ad_date')} FROM "JobPostings"
			 ${baseWhere} AND ${ident('ad_date')} IS NOT NULL
			 ORDER BY ${ident('ad_date')} DESC
			 LIMIT 1`,
			baseParams
		),
		query<{ file_creation_date: Date | null }>(
			`SELECT ${ident('file_creation_date')} FROM "JobPostings"
			 ${baseWhere} AND ${ident('file_creation_date')} IS NOT NULL
			 ORDER BY ${ident('file_creation_date')} DESC
			 LIMIT 1`,
			baseParams
		)
	]);

	const candidates = [
		toDateKey(latestAd[0]?.ad_date),
		toDateKey(latestFile[0]?.file_creation_date)
	].filter((value): value is string => Boolean(value));

	if (candidates.length === 0) return null;
	return candidates.sort().at(-1) ?? null;
}

/**
 * Tag filter SQL for browse filters (mirrors previous Prisma `buildJobCategoryTagWhere`).
 * Returns null when the category is a no-op (e.g. latest_posted_day handled elsewhere).
 */
export function buildJobCategoryTagWhereSql(
	category: JobCategoryFilter,
	opts: JobCategoryWhereOpts | undefined,
	b: SqlBuilder
): string | null {
	if (category.latest_posted_day) return null;
	if (category.closing_soon_within_days != null) {
		return resolveClosingSoonSql(category.closing_soon_within_days, opts?.closing_on, b);
	}
	const match = categoryMatchSql(category, b);
	if (!match) return null;
	if (category.title_exclude_terms?.length) {
		return b.andGroup([match, titleExcludeSql(category.title_exclude_terms, b)]);
	}
	return match;
}

export async function buildJobCategoryWhereSql(
	category: JobCategoryFilter,
	opts?: JobCategoryWhereOpts
): Promise<{ whereSql: string; params: unknown[] }> {
	const b = new SqlBuilder();
	activeNonExpiredSql(b);

	if (category.latest_posted_day) {
		const dateKey = await resolveLatestPostedDay();
		if (dateKey) {
			b.and(latestPostedDaySql(dateKey, b));
		} else {
			b.and(`${ident('row_id')} = ${b.param(-1)}`);
		}
	} else if (category.closing_soon_within_days != null) {
		b.and(resolveClosingSoonSql(category.closing_soon_within_days, opts?.closing_on, b));
	} else {
		const match = categoryMatchSql(category, b);
		if (match) b.and(match);
	}

	if (category.title_exclude_terms?.length) {
		b.and(titleExcludeSql(category.title_exclude_terms, b));
	}

	return { whereSql: b.whereSql, params: b.params };
}

export const TAG_SHARE_PAGE_SIZE = 12;

function orderBySqlForCategory(category: JobCategoryFilter): string {
	if (category.closing_soon_within_days != null) {
		return `ORDER BY ${ident('last_date_to_apply')} ASC NULLS LAST, ${ident('ad_date')} DESC NULLS LAST, ${ident('row_id')} DESC`;
	}
	return `ORDER BY ${ident('ad_date')} DESC NULLS LAST, ${ident('file_creation_date')} DESC NULLS LAST, ${ident('row_id')} DESC`;
}

function filterJobsWithRowId<T extends { row_id: number | null }>(
	rawJobs: T[]
): (T & { row_id: number })[] {
	return rawJobs.filter((job): job is T & { row_id: number } => job.row_id != null);
}

export type JobCategoryJobsAllResult = {
	jobs: ListJob[];
	updatedAt: string;
	postedDay: string | null;
};

export type JobCategoryJobsPaginatedResult = JobCategoryJobsAllResult & {
	total: number;
	page: number;
	pageSize: number;
	totalPages: number;
};

export type LoadJobCategoryJobsOpts = {
	page?: number;
	pageSize?: number;
	/** Exact closing date (YYYY-MM-DD); only applied for closing-soon categories. */
	closing_on?: string | null;
};

const CATEGORY_JOBS_TTL_MS = 60 * 1000;
const CATEGORY_JOBS_CACHE_MAX = 32;
const categoryJobsCache = new Map<
	string,
	{ value: JobCategoryJobsAllResult | JobCategoryJobsPaginatedResult; expiresAt: number }
>();

function categoryJobsCacheKey(
	category: JobCategoryFilter,
	opts?: LoadJobCategoryJobsOpts
): string {
	return JSON.stringify({
		column: category.column ?? null,
		degree_area_terms: category.degree_area_terms ?? null,
		title_terms: category.title_terms ?? null,
		title_exclude_terms: category.title_exclude_terms ?? null,
		degrees_terms: category.degrees_terms ?? null,
		education_level_terms: category.education_level_terms ?? null,
		latest_posted_day: category.latest_posted_day ?? false,
		closing_soon_within_days: category.closing_soon_within_days ?? null,
		transgender_applicable: category.transgender_applicable ?? false,
		page: opts?.page ?? null,
		pageSize: opts?.pageSize ?? null,
		closing_on: opts?.closing_on ?? null
	});
}

export async function loadJobCategoryJobs(
	category: JobCategoryFilter,
	opts: LoadJobCategoryJobsOpts & { page: number; pageSize?: number }
): Promise<JobCategoryJobsPaginatedResult>;
export async function loadJobCategoryJobs(
	category: JobCategoryFilter,
	opts?: LoadJobCategoryJobsOpts
): Promise<JobCategoryJobsAllResult>;
export async function loadJobCategoryJobs(
	category: JobCategoryFilter,
	opts?: LoadJobCategoryJobsOpts
): Promise<JobCategoryJobsAllResult | JobCategoryJobsPaginatedResult> {
	const key = categoryJobsCacheKey(category, opts);
	const now = Date.now();
	const mem = categoryJobsCache.get(key);
	if (mem) {
		categoryJobsCache.delete(key);
		if (mem.expiresAt > now) {
			categoryJobsCache.set(key, mem);
			return mem.value;
		}
	}

	const value = await withEdgeCache(`category-jobs:${key}`, () => queryCategoryJobs(category, opts));
	categoryJobsCache.set(key, { value, expiresAt: now + CATEGORY_JOBS_TTL_MS });
	while (categoryJobsCache.size > CATEGORY_JOBS_CACHE_MAX) {
		const oldest = categoryJobsCache.keys().next().value;
		if (oldest === undefined) break;
		categoryJobsCache.delete(oldest);
	}
	return value;
}

async function queryCategoryJobs(
	category: JobCategoryFilter,
	opts?: LoadJobCategoryJobsOpts
): Promise<JobCategoryJobsAllResult | JobCategoryJobsPaginatedResult> {
	const postedDay = category.latest_posted_day ? await resolveLatestPostedDay() : null;
	const whereOpts: JobCategoryWhereOpts = { closing_on: opts?.closing_on };

	let whereSql: string;
	let params: unknown[];
	if (category.latest_posted_day) {
		const b = new SqlBuilder();
		activeNonExpiredSql(b);
		if (postedDay) {
			b.and(latestPostedDaySql(postedDay, b));
		} else {
			b.and(`${ident('row_id')} = ${b.param(-1)}`);
		}
		whereSql = b.whereSql;
		params = b.params;
	} else {
		({ whereSql, params } = await buildJobCategoryWhereSql(category, whereOpts));
	}

	const orderBy = orderBySqlForCategory(category);
	const updatedAt = new Date().toISOString();

	if (opts?.page != null || opts?.pageSize != null) {
		const pageSize = opts.pageSize ?? TAG_SHARE_PAGE_SIZE;
		const requestedPage = Math.max(1, opts.page ?? 1);
		const countRows = await query<{ count: number }>(
			`SELECT COUNT(*)::int AS count FROM "JobPostings" ${whereSql}`,
			params
		);
		const total = Number(countRows[0]?.count ?? 0);
		const totalPages = Math.max(1, Math.ceil(total / pageSize));
		const page = Math.min(requestedPage, totalPages);
		const skip = (page - 1) * pageSize;

		const listParams = [...params, pageSize, skip];
		const limitPh = `$${listParams.length - 1}`;
		const offsetPh = `$${listParams.length}`;

		const rawJobs = await query<Record<string, unknown>>(
			`SELECT ${LIST_JOB_SQL_COLUMNS}
			 FROM "JobPostings"
			 ${whereSql}
			 ${orderBy}
			 LIMIT ${limitPh} OFFSET ${offsetPh}`,
			listParams
		);

		return {
			jobs: toListJobs(
				filterJobsWithRowId(
					rawJobs as unknown as { row_id: number | null }[]
				) as unknown as Parameters<typeof toListJobs>[0]
			),
			total,
			page,
			pageSize,
			totalPages,
			updatedAt,
			postedDay
		};
	}

	const listParams = [...params, MAX_UNPAGED_CATEGORY_JOBS];
	const limitPh = `$${listParams.length}`;
	const rawJobs = await query<Record<string, unknown>>(
		`SELECT ${LIST_JOB_SQL_COLUMNS}
		 FROM "JobPostings"
		 ${whereSql}
		 ${orderBy}
		 LIMIT ${limitPh}`,
		listParams
	);

	return {
		jobs: toListJobs(
			filterJobsWithRowId(
				rawJobs as unknown as { row_id: number | null }[]
			) as unknown as Parameters<typeof toListJobs>[0]
		),
		updatedAt,
		postedDay
	};
}

export async function countJobCategoryJobs(category: JobCategoryFilter) {
	const { whereSql, params } = await buildJobCategoryWhereSql(category);
	const rows = await query<{ count: number }>(
		`SELECT COUNT(*)::int AS count FROM "JobPostings" ${whereSql}`,
		params
	);
	return Number(rows[0]?.count ?? 0);
}

const TAG_COUNT_TTL_MS = 5 * 60 * 1000;
const TAG_COUNT_CHUNK = 20;
const tagCountCache = new Map<string, { count: number; expiresAt: number }>();

/** Category predicate only. Caller applies the active, non-expired WHERE. */
function tagCountFilterSql(
	category: JobCategoryFilter,
	b: SqlBuilder,
	postedDay: string | null
): string {
	let match: string | null;
	if (category.latest_posted_day) {
		match = postedDay
			? latestPostedDaySql(postedDay, b)
			: `${ident('row_id')} = ${b.param(-1)}`;
	} else if (category.closing_soon_within_days != null) {
		match = resolveClosingSoonSql(category.closing_soon_within_days, undefined, b);
	} else {
		match = categoryMatchSql(category, b);
	}

	if (category.title_exclude_terms?.length) {
		const exclude = titleExcludeSql(category.title_exclude_terms, b);
		return match ? b.andGroup([match, exclude]) : exclude;
	}
	return match ?? 'TRUE';
}

/** One scan per chunk, same counts as calling `countJobCategoryJobs` per tag. */
async function countTagChunk(
	tags: (JobCategoryFilter & { slug: string })[],
	postedDay: string | null
): Promise<Record<string, number>> {
	const b = new SqlBuilder();
	activeNonExpiredSql(b);
	const selectList = tags
		.map(
			(tag, index) =>
				`COUNT(*) FILTER (WHERE ${tagCountFilterSql(tag, b, postedDay)})::int AS c${index}`
		)
		.join(', ');
	const rows = await query<Record<string, number | string>>(
		`SELECT ${selectList} FROM "JobPostings" ${b.whereSql}`,
		b.params
	);
	const row = rows[0] ?? {};
	const counts: Record<string, number> = {};
	tags.forEach((tag, index) => {
		counts[tag.slug] = Number(row[`c${index}`] ?? 0);
	});
	return counts;
}

/** Counts for arbitrary category slugs — per-slug cache, unknown slugs omitted. */
export async function getTagCountsBySlugs(slugs: string[]): Promise<Record<string, number>> {
	const now = Date.now();
	const unique = [...new Set(slugs.map((s) => s.trim().toLowerCase()).filter(Boolean))];
	const tagBySlug = new Map(getJobCategoryTags().map((tag) => [tag.slug, tag]));
	const result: Record<string, number> = {};
	const missing: string[] = [];

	for (const slug of unique) {
		const cached = tagCountCache.get(slug);
		if (cached && cached.expiresAt > now) {
			result[slug] = cached.count;
		} else if (tagBySlug.has(slug)) {
			missing.push(slug);
		}
	}

	if (missing.length) {
		const edgeKey = `tag-counts:${[...missing].sort().join(',')}`;
		const edge = await withEdgeCache(edgeKey, async () => {
			const tags = missing.map((slug) => tagBySlug.get(slug)!);
			const postedDay = tags.some((tag) => tag.latest_posted_day)
				? await resolveLatestPostedDay()
				: null;
			const counts: Record<string, number> = {};
			for (let i = 0; i < tags.length; i += TAG_COUNT_CHUNK) {
				Object.assign(counts, await countTagChunk(tags.slice(i, i + TAG_COUNT_CHUNK), postedDay));
			}
			return counts;
		});
		for (const slug of missing) {
			const count = edge[slug] ?? 0;
			tagCountCache.set(slug, { count, expiresAt: now + TAG_COUNT_TTL_MS });
			result[slug] = count;
		}
	}

	return result;
}

/** Home page tag counts — fixed curated list, cached briefly. */
export async function getTopTagCounts(): Promise<TagJobCount[]> {
	const now = Date.now();
	if (topTagsCache && topTagsCache.expiresAt > now) {
		return topTagsCache.data;
	}

	const data = await withEdgeCache('top-tag-counts', async () => {
		const tagBySlug = new Map(getJobCategoryTags().map((tag) => [tag.slug, tag]));
		const counts = await getTagCountsBySlugs([...HOME_PAGE_TAG_SLUGS]);
		return HOME_PAGE_TAG_SLUGS.map((slug) => {
			const tag = tagBySlug.get(slug);
			if (!tag) throw new Error(`Unknown home page tag slug: ${slug}`);

			return {
				slug: tag.slug,
				label: HOME_PAGE_TAG_LABELS[slug] ?? tag.label,
				count: counts[slug] ?? 0
			};
		});
	});

	topTagsCache = { data, expiresAt: now + TOP_TAGS_TTL_MS };
	return data;
}
