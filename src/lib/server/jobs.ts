import { logSearch } from '$lib/server/search-log';
import type { JobQueryTracking } from '$lib/server/request-context';
import { getJobCategoryTags } from '$lib/job-category-pages';
import { selectedDomicileRegions } from '$lib/domicile-regions';
import { getTagCountsBySlugs } from '$lib/server/job-category-jobs';
import { DEGREE_SPECIALIZATIONS } from '$lib/degree-specializations';
import { PORTAL_OPTIONS } from '$lib/filter-static-options';
import { JOB_PORTAL_BY_LABEL } from '$lib/job-portals';
import { toListJobs, type ListJob } from '$lib/server/job-list-dto';
import { withEdgeCache, edgeCacheGet, edgeCacheSet } from '$lib/server/edge-cache';
import { query } from '$lib/server/db';
import { ident, ilikeContains, SqlBuilder } from '$lib/server/sql';
import {
	buildFuzzySearchScoreSql,
	buildFuzzySearchWhereSql,
	buildJobOrderBySql,
	buildJobWhereSql,
	buildPersonalizedScoreSql,
	buildSearchScoreSql,
	LIST_JOB_SQL_COLUMNS
} from '$lib/server/job-where-sql';
import type { PersonalizedContext } from '$lib/server/personalized-jobs';
import {
	DEFAULT_SEARCH_CAPABILITIES,
	getSearchCapabilities,
	type SearchCapabilities
} from '$lib/server/search-capabilities';
import {
	countActiveMultiValueParts,
	distinctActiveMultiValueParts,
	rankActiveMultiValueParts
} from '$lib/server/multi-value-counts';
import {
	splitMultiValue,
	toDateKey,
	formatDateLabel,
	parseGenderFilter,
	GENDER_BROWSE_LINKS,
	isAgeFilterActive,
	isQualificationFilterActive,
	isCollarFilterActive,
	selectedQualificationLevels,
	selectedCollars,
	clampAgeFilter,
	selectedDomiciles,
	selectedTags,
	urlWithRepairedDegreeAreas,
	type JobSort,
	type FilterParams,
	type GenderKind,
	type AgeMaxPreset,
	normalizeGradeFilter
} from '$lib/jobs-utils';

export type { JobSort };
export { splitMultiValue } from '$lib/jobs-utils';

export type JobFilters = FilterParams & {
	degree_areas: string[];
	education_level: string | null;
	ad_date: string | null;
	/** Exact match on `last_date_to_apply` (YYYY-MM-DD). */
	closing_on: string | null;
	posted_by: string | null;
	donor_name: string | null;
	portal: string | null;
	gender: GenderKind | null;
	qualification: number[];
	qualification_from: number | null;
	qualification_to: number | null;
	grade: string | null;
	/** @deprecated Legacy single-age filter */
	age: number | null;
	age_from: number | null;
	age_to: number | null;
	include_no_max_age: boolean;
	age_max: AgeMaxPreset | null;
	place_of_posting: string | null;
	domicile: string[];
	domicile_region: string[];
	tag: string[];
	department: string | null;
	/** Included White / Blue / Grey collar levels; empty = all. */
	collar: string[];
	/** Provincial posting flag (DB column is boolean). */
	province: boolean | null;
	/** Filter by project/program name */
	program: string | null;
	keyword: string | null;
	q: string | null;
	/** Only include postings that have a non-null `salary` column value */
	has_salary: boolean;
	/** Only permanent jobs (`employment_type` = Permanent). */
	permanent_only: boolean;
	/** Personalized mode: hide jobs open only to females / women-only flag. */
	exclude_female_only: boolean;
	/** Personalized mode: fuzzy terms from profile degree title / specialization. */
	personalized_degree_terms: string[];
	/** Server-only personalized profile context for eligibility & SQL relevance scoring. */
	personalized_context?: PersonalizedContext | null;
	/** Only women-eligible jobs (`gender` contains “Female”). */
	women_only: boolean;
	/** Only transgender-applicable jobs (`gender` contains “Transgender”). */
	transgender_applicable: boolean;
	/** Only jobs with disability quota (`disability_quota` = true). */
	disability_quota: boolean;
	/** Only jobs with minority quota (`minority_quota` = true). */
	minority_quota: boolean;
	/** @deprecated Prefer salary_from */
	min_salary: number | null;
	salary_from: number | null;
	salary_to: number | null;
	/**
	 * Include expired/inactive jobs.
	 * Off (default): `is_active = 1` and non-past deadlines.
	 * On: all `is_active` values and past deadlines.
	 */
	show_expired: boolean;
	sort: JobSort;
	page: number;
	pageSize: number;
};

export type FilterOptions = {
	degree_areas: string[];
	degrees: string[];
	/** Curated specialization labels from `src/lib/data/degree-specializations.json`. */
	specializations: string[];
	education_levels: string[];
	grades: string[];
	places: string[];
	domiciles: string[];
	portals: string[];
	salary_max: number;
};

export type BrowseEducationLink = {
	label: string;
	count: number;
};

export type BrowseAdDateLink = {
	value: string;
	label: string;
	count: number;
};

export type BrowsePostedByLink = {
	label: string;
	count: number;
};

export type BrowseDonorLink = {
	label: string;
	count: number;
};

export type BrowseGenderLink = {
	value: GenderKind;
	label: string;
	count: number;
};

export type BrowseDegreeAreaLink = {
	label: string;
	count: number;
};

export type BrowseJobInterestLeaf = {
	label: string;
	count: number;
	degree_areas?: string[];
	education_level?: string;
	q?: string;
};

export type BrowseJobInterestBranch = {
	label: string;
	count: number;
	children: BrowseJobInterestLeaf[];
};

export type BrowseByCategoryData = {
	adDates: BrowseAdDateLink[];
	postedBy: BrowsePostedByLink[];
	donors: BrowseDonorLink[];
	genders: BrowseGenderLink[];
	degreeAreas: BrowseDegreeAreaLink[];
	educationLevels: BrowseEducationLink[];
	jobInterestTree: BrowseJobInterestBranch[];
	topTags: { slug: string; label: string; count: number }[];
};

export type PortalJobCount = {
	label: string;
	count: number;
};

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const FILTER_OPTIONS_TTL_MS = 5 * 60 * 1000;
const FILTER_OPTIONS_CAP = 50;
const BROWSE_COUNTS_TTL_MS = 5 * 60 * 1000;
/**
 * Short TTL for browse list pages (homepage + infinite scroll).
 * Cuts repeat Worker CPU on Cloudflare when many clients request the same page.
 */
const LIST_JOBS_TTL_MS = 60 * 1000;
/** Bound isolate memory — Map insertion order acts as a simple LRU. */
const LIST_JOBS_CACHE_MAX = 32;

type ListJobsResult = {
	jobs: ListJob[];
	total: number;
	page: number;
	pageSize: number;
	totalPages: number;
	/** True when primary `?q` search had 0 exact/FTS hits and pg_trgm typo fallback returned results. */
	fuzzyFallbackUsed?: boolean;
	/** Non-zero when `?q` + active filters returned 0 results, showing how many match `?q` alone. */
	relaxedTotal?: number | null;
};

export type ListJobsOptions = {
	/** When set (e.g. infinite scroll), skip the expensive COUNT and reuse this total. */
	knownTotal?: number;
};

type CacheEntry<T> = { value: T; expiresAt: number };

/**
 * Rows and counts are cached separately so a client-supplied `knownTotal` never
 * enters the shared cache. Only resolved values are shared across requests — a
 * pending promise tied to another (possibly cancelled) Worker request is not.
 */
const listPageCache = new Map<string, CacheEntry<ListJob[]>>();
const listCountCache = new Map<string, CacheEntry<number>>();
const jobSlugCache = new Map<string, CacheEntry<JobPostingRow>>();

async function cachedValue<T>(
	cache: Map<string, CacheEntry<T>>,
	key: string,
	load: () => Promise<T>
): Promise<T> {
	const entry = cache.get(key);
	if (entry) {
		cache.delete(key);
		if (entry.expiresAt > Date.now()) {
			cache.set(key, entry);
			return entry.value;
		}
	}
	const value = await load();
	cache.set(key, { value, expiresAt: Date.now() + LIST_JOBS_TTL_MS });
	while (cache.size > LIST_JOBS_CACHE_MAX) {
		const oldest = cache.keys().next().value;
		if (oldest === undefined) break;
		cache.delete(oldest);
	}
	return value;
}

function normalizeKnownTotal(knownTotal: number | undefined): number | null {
	return knownTotal != null && Number.isFinite(knownTotal) && knownTotal >= 0
		? Math.floor(knownTotal)
		: null;
}

const JOB_INTEREST_TAXONOMY: {
	label: string;
	children: { label: string; degree_areas?: string[]; education_level?: string; q?: string }[];
}[] = [
	{
		label: 'Engineering',
		children: [
			{ label: 'Mechanical', degree_areas: ['Mechanical'] },
			{ label: 'Electrical', degree_areas: ['Electrical'] },
			{ label: 'Civil', degree_areas: ['Civil'] },
			{ label: 'Chemical', degree_areas: ['Chemical'] },
			{ label: 'Electronics', degree_areas: ['Electronics'] },
			{ label: 'Metallurgy', degree_areas: ['Metallurgy'] },
			{ label: 'Mechatronics', degree_areas: ['Mechatronics'] },
			{ label: 'Architecture', degree_areas: ['Architecture'] },
			{ label: 'Transportation', degree_areas: ['Transportation'] }
		]
	},
	{
		label: 'Medical & Allied Health',
		children: [
			{ label: 'MBBS', degree_areas: ['MBBS'] },
			{ label: 'FCPS', degree_areas: ['FCPS'] },
			{ label: 'MCPS', degree_areas: ['MCPS'] },
			{ label: 'Nursing', degree_areas: ['Nursing'] },
			{ label: 'Pharmacist', degree_areas: ['Pharmacy', 'Pharm-D', 'Pharm D', 'Pharmacist'] },
			{ label: 'BDS', degree_areas: ['BDS'] },
			{ label: 'DPT', degree_areas: ['DPT'] },
			{ label: 'Anesthesia', degree_areas: ['Anesthesia'] },
			{ label: 'Radiology', degree_areas: ['Radiology'] },
			{ label: 'Medical Lab Technology', degree_areas: ['Medical Lab Technology'] },
			{ label: 'Physiotherapy', degree_areas: ['Physiotherapy'] },
			{
				label: 'Critical Care',
				degree_areas: ['Adult Intensive Care', 'Pediatric Intensive Care', 'Critical Care Medicine']
			},
			{ label: 'Psychiatry', degree_areas: ['Psychiatry'] },
			{ label: 'Pulmonology', degree_areas: ['Pulmonology'] },
			{ label: 'Nephrology', degree_areas: ['Nephrology'] }
		]
	},
	{
		label: 'Education & Teaching',
		children: [
			{ label: 'B.Ed', degree_areas: ['B.Ed'] },
			{ label: 'M.Ed', degree_areas: ['M.Ed'] },
			{ label: 'Education', degree_areas: ['Education'] },
			{ label: 'Physical Education', degree_areas: ['Physical Education'] },
			{ label: 'Teacher', q: 'teacher' },
			{ label: 'Lecturer', q: 'lecturer' },
			{ label: 'Professor', q: 'professor' },
			{ label: 'Instructor', q: 'instructor' },
			{ label: 'Principal', q: 'principal' }
		]
	},
	{
		label: 'Accounting & Finance',
		children: [
			{ label: 'ACCA', degree_areas: ['ACCA'] },
			{ label: 'CA', degree_areas: ['CA'] },
			{ label: 'ACMA', degree_areas: ['ACMA', 'ICMA'] },
			{ label: 'FCMA', degree_areas: ['FCMA'] },
			{ label: 'CFA', degree_areas: ['CFA'] },
			{ label: 'B.Com', degree_areas: ['B.Com'] },
			{ label: 'M.Com', degree_areas: ['M.Com'] },
			{ label: 'Accounts', degree_areas: ['Accounts'] }
		]
	},
	{
		label: 'Management & Administration',
		children: [
			{ label: 'MBA', degree_areas: ['MBA'] },
			{ label: 'BBA', degree_areas: ['BBA'] },
			{ label: 'Business Administration', degree_areas: ['Business Administration'] },
			{ label: 'Public Administration', degree_areas: ['Public Administration'] },
			{ label: 'MPA', degree_areas: ['MPA'] },
			{ label: 'Project Management', degree_areas: ['Project Management'] },
			{ label: 'Economics', degree_areas: ['Economics'] },
			{ label: 'Human Resources', degree_areas: ['Human Resources', 'HR'] },
			{ label: 'Supply Chain', degree_areas: ['Supply Chain'] },
			{ label: 'Public Policy', degree_areas: ['Public Policy'] }
		]
	},
	{
		label: 'Information Technology',
		children: [
			{ label: 'Computer Science', degree_areas: ['Computer Science', 'Computer'] },
			{ label: 'Artificial Intelligence', degree_areas: ['Artificial Intelligence'] },
			{ label: 'Data Science', degree_areas: ['Data Science'] },
			{ label: 'IT', degree_areas: ['IT', 'Information Technology'] },
			{ label: 'BSCS / BCS', degree_areas: ['BSCS', 'BCS'] },
			{ label: 'BSIT / BSSE', degree_areas: ['BSIT', 'BSSE'] },
			{ label: 'B.Tech', degree_areas: ['B.Tech'] },
			{ label: 'Cyber Security', degree_areas: ['Cyber Security', 'Cybersecurity'] },
			{ label: 'Information Systems', degree_areas: ['Information Systems'] },
			{ label: 'Networking', degree_areas: ['Networking'] },
			{ label: 'Web Development', degree_areas: ['Web Development'] },
			{ label: 'Software Engineer', q: 'software engineer' }
		]
	},
	{
		label: 'Technical & Skilled',
		children: [
			{ label: 'Diploma (DAE)', education_level: 'Diploma' },
			{ label: 'Matric', degree_areas: ['Matric'] },
			{ label: 'Technician', q: 'technician' },
			{ label: 'Fitter', q: 'fitter' },
			{ label: 'Operator', q: 'operator' },
			{ label: 'Driver', q: 'driver' },
			{ label: 'Security', q: 'security' }
		]
	},
	{
		label: 'Government & Executive',
		children: [
			{ label: 'Officer', q: 'officer' },
			{ label: 'Director', q: 'director' },
			{ label: 'Manager', q: 'manager' },
			{ label: 'Deputy', q: 'deputy' },
			{ label: 'Supervisor', q: 'supervisor' }
		]
	},
	{
		label: 'Law & Legal',
		children: [
			{ label: 'LLB', degree_areas: ['LLB'] },
			{ label: 'LLM', degree_areas: ['LLM'] },
			{ label: 'Law', degree_areas: ['Law'] },
			{ label: 'Legal Advisor', q: 'legal advisor' }
		]
	},
	{
		label: 'Social Sciences & Humanities',
		children: [
			{ label: 'Political Science', degree_areas: ['Political Science'] },
			{ label: 'International Relations', degree_areas: ['International Relations'] },
			{ label: 'Psychology', degree_areas: ['Psychology'] },
			{ label: 'Sociology', degree_areas: ['Sociology'] },
			{ label: 'Statistics', degree_areas: ['Statistics'] },
			{ label: 'Mass Communication', degree_areas: ['Mass Communication'] },
			{ label: 'English', degree_areas: ['English'] },
			{ label: 'Urdu', degree_areas: ['Urdu'] },
			{ label: 'Islamic Studies', degree_areas: ['Islamic Studies'] },
			{ label: 'Social Sciences', degree_areas: ['Social Sciences'] }
		]
	},
	{
		label: 'Natural Sciences',
		children: [
			{ label: 'Physics', degree_areas: ['Physics'] },
			{ label: 'Chemistry', degree_areas: ['Chemistry'] },
			{ label: 'Mathematics', degree_areas: ['Mathematics'] },
			{ label: 'Biology', degree_areas: ['Biology', 'Molecular Biology'] },
			{ label: 'Biotechnology', degree_areas: ['Biotechnology'] },
			{ label: 'Environmental Science', degree_areas: ['Environmental Science', 'Environmental Sciences'] },
			{ label: 'Bio-Medical', degree_areas: ['Bio-Medical'] }
		]
	},
	{
		label: 'Agriculture & Veterinary',
		children: [
			{ label: 'Agriculture', degree_areas: ['Agriculture'] },
			{ label: 'Agronomy', degree_areas: ['Agronomy'] },
			{ label: 'Horticulture', degree_areas: ['Horticulture'] },
			{ label: 'Forestry', degree_areas: ['Forestry'] },
			{ label: 'Veterinary', degree_areas: ['Veterinary'] }
		]
	},
	{
		label: 'Clerical & Office',
		children: [
			{ label: 'Clerk', q: 'clerk' },
			{ label: 'Naib Qasid', q: 'naib qasid' },
			{ label: 'Stenographer', q: 'stenographer' },
			{ label: 'Data Entry', q: 'data entry' },
			{ label: 'Office Assistant', q: 'office assistant' },
			{ label: 'Admin', q: 'admin' },
			{ label: 'Assistant', q: 'assistant' }
		]
	},
	{
		label: 'Research & Academia',
		children: [
			{ label: 'Research', q: 'research' },
			{ label: 'Assistant Professor', q: 'assistant professor' },
			{ label: 'Associate Professor', q: 'associate professor' },
			{ label: 'Research Fellow', q: 'fellow' }
		]
	}
];

let filterOptionsCache: { data: FilterOptions; expiresAt: number } | null = null;
let closingOnDatesCache: { data: string[]; expiresAt: number } | null = null;
let postedOnDatesCache: { data: string[]; expiresAt: number } | null = null;
let browseCountsCache: { data: BrowseByCategoryData; expiresAt: number } | null = null;
let portalCountsCache: { data: PortalJobCount[]; expiresAt: number } | null = null;

function parsePositiveInt(value: string | null, fallback: number, max?: number): number {
	if (!value) return fallback;
	const n = Number.parseInt(value, 10);
	if (!Number.isFinite(n) || n < 1) return fallback;
	if (max !== undefined && n > max) return max;
	return n;
}

function parseOptionalPositiveInt(value: string | null): number | null {
	if (!value) return null;
	const n = Number.parseInt(value, 10);
	if (!Number.isFinite(n) || n < 1) return null;
	return n;
}

function parseOptionalQualificationLevel(value: string | null): number | null {
	if (!value) return null;
	const n = Number.parseInt(value, 10);
	if (!Number.isFinite(n) || n < 0 || n > 7) return null;
	return n;
}

function parseOptionalBoolean(value: string | null): boolean | null {
	if (!value) return null;
	const key = value.trim().toLowerCase();
	if (key === '1' || key === 'true' || key === 'yes') return true;
	if (key === '0' || key === 'false' || key === 'no') return false;
	return null;
}

function firstParam(url: URL, key: string): string | null {
	const v = url.searchParams.get(key)?.trim();
	return v ? v : null;
}

/** Collect multi-value params from repeated keys and/or comma-separated entries. */
function parseMultiParam(url: URL, key: string): string[] {
	const all = url.searchParams.getAll(key);
	const parts: string[] = [];
	for (const entry of all) {
		parts.push(...splitMultiValue(entry));
	}
	return selectedDomiciles({ domicile: parts });
}

/** Collect multi-value degree_areas from repeated params and/or a single comma-separated param. */
function parseDegreeAreas(url: URL): string[] {
	return parseMultiParam(url, 'degree_areas');
}

function parseUserAge(url: URL): number | null {
	const value = parseOptionalPositiveInt(firstParam(url, 'age'));
	return value != null ? clampAgeFilter(value) : null;
}

function parseQualificationFrom(url: URL): number | null {
	return parseOptionalQualificationLevel(firstParam(url, 'qualification_from'));
}

function parseQualificationTo(url: URL): number | null {
	const toParam = parseOptionalQualificationLevel(firstParam(url, 'qualification_to'));
	if (toParam != null) return toParam;
	return parseOptionalQualificationLevel(firstParam(url, 'qualification_level'));
}

function parseQualificationLevels(url: URL): number[] {
	const fromParams = url.searchParams
		.getAll('qualification')
		.map((v) => parseOptionalQualificationLevel(v))
		.filter((n): n is number => n != null);

	return selectedQualificationLevels({
		qualification: fromParams,
		qualification_from: parseQualificationFrom(url),
		qualification_to: parseQualificationTo(url)
	});
}

export function parseJobFilters(url: URL): JobFilters {
	const effectiveUrl = urlWithRepairedDegreeAreas(url);
	const sortParam = firstParam(effectiveUrl, 'sort');
	const personalized = effectiveUrl.searchParams.get('personalized') === '1';
	// Default sort is always 'newest' so the latest posted jobs stay at the top;
	// relevance acts as a tie-breaker within each posting date, and 'relevance' ("Best Match")
	// can be selected explicitly.
	const sort: JobSort =
		sortParam === 'closing_soon'
			? 'closing_soon'
			: sortParam === 'salary'
				? 'salary'
				: sortParam === 'relevance'
					? 'relevance'
					: 'newest';
	const userAge = parseUserAge(effectiveUrl);

	return {
		degree_areas: parseDegreeAreas(effectiveUrl),
		education_level: firstParam(effectiveUrl, 'education_level'),
		ad_date: toDateKey(firstParam(effectiveUrl, 'ad_date')),
		closing_on: toDateKey(firstParam(effectiveUrl, 'closing_on')),
		posted_by: firstParam(effectiveUrl, 'posted_by'),
		donor_name: firstParam(effectiveUrl, 'donor_name'),
		portal: firstParam(effectiveUrl, 'portal'),
		gender: parseGenderFilter(firstParam(effectiveUrl, 'gender')),
		qualification: parseQualificationLevels(effectiveUrl),
		qualification_from: parseQualificationFrom(effectiveUrl),
		qualification_to: parseQualificationTo(effectiveUrl),
		grade: normalizeGradeFilter(firstParam(effectiveUrl, 'grade')),
		age: userAge,
		age_from: null,
		age_to: null,
		include_no_max_age: true,
		age_max: null,
		place_of_posting: firstParam(effectiveUrl, 'place_of_posting'),
		domicile: parseMultiParam(effectiveUrl, 'domicile'),
		domicile_region: selectedDomicileRegions({
			domicile_region: effectiveUrl.searchParams.getAll('domicile_region')
		}),
		tag: selectedTags({ tag: effectiveUrl.searchParams.getAll('tag') }),
		department: firstParam(effectiveUrl, 'department'),
		collar: selectedCollars({ collar: effectiveUrl.searchParams.getAll('collar') }),
		province: parseOptionalBoolean(firstParam(effectiveUrl, 'province')),
		program: firstParam(effectiveUrl, 'program'),
		keyword: firstParam(effectiveUrl, 'keyword'),
		q: firstParam(effectiveUrl, 'q'),
		has_salary: effectiveUrl.searchParams.get('has_salary') === '1',
		permanent_only: effectiveUrl.searchParams.get('permanent') === '1',
		personalized,
		exclude_female_only: false,
		personalized_degree_terms: [],
		personalized_context: null,
		women_only: effectiveUrl.searchParams.get('women') === '1',
		transgender_applicable: effectiveUrl.searchParams.get('transgender') === '1',
		disability_quota: effectiveUrl.searchParams.get('disability') === '1',
		minority_quota: effectiveUrl.searchParams.get('minority') === '1',
		min_salary: parseOptionalPositiveInt(firstParam(effectiveUrl, 'min_salary')),
		salary_from:
			parseOptionalPositiveInt(firstParam(effectiveUrl, 'salary_from')) ??
			parseOptionalPositiveInt(firstParam(effectiveUrl, 'min_salary')),
		salary_to: parseOptionalPositiveInt(firstParam(effectiveUrl, 'salary_to')),
		show_expired: effectiveUrl.searchParams.get('show_expired') === '1',
		sort,
		page: parsePositiveInt(firstParam(effectiveUrl, 'page'), 1),
		pageSize: parsePositiveInt(firstParam(effectiveUrl, 'pageSize'), DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE)
	};
}

export function filtersAreActive(filters: JobFilters): boolean {
	return Boolean(
		filters.degree_areas.length ||
			filters.education_level ||
			filters.ad_date ||
			filters.closing_on ||
			filters.posted_by ||
			filters.donor_name ||
			filters.portal ||
			filters.gender ||
			isQualificationFilterActive(filters) ||
			filters.grade ||
			isAgeFilterActive(filters) ||
			filters.place_of_posting ||
			filters.domicile.length ||
			filters.domicile_region.length ||
			filters.tag.length ||
			filters.department ||
			isCollarFilterActive(filters) ||
			filters.province != null ||
			filters.program ||
			filters.keyword ||
			filters.q ||
			filters.has_salary ||
			filters.permanent_only ||
			filters.personalized ||
			filters.women_only ||
			filters.transgender_applicable ||
			filters.disability_quota ||
			filters.minority_quota ||
			filters.min_salary != null ||
			filters.salary_from != null ||
			filters.salary_to != null ||
			filters.show_expired
	);
}

function maybeLogJobSearch(
	filters: JobFilters,
	result: ListJobsResult,
	tracking?: JobQueryTracking
): void {
	if (!tracking) return;
	const shouldLog = tracking.log ?? filtersAreActive(filters);
	if (!shouldLog) return;
	logSearch(filters, result.total, tracking);
}

async function countJobWhere(whereSql: string, params: unknown[]): Promise<number> {
	const rows = await query<{ count: number | string }>(
		`SELECT COUNT(*)::int AS count FROM "JobPostings" ${whereSql}`,
		params
	);
	return Number(rows[0]?.count ?? 0);
}

async function resolveCapabilitiesForFilters(filters: JobFilters): Promise<SearchCapabilities> {
	if (!filters.personalized_context && !filters.q) {
		return DEFAULT_SEARCH_CAPABILITIES;
	}
	return getSearchCapabilities();
}

/** Total matching jobs for the current filters — independent of pagination / row fetch. */
export async function countJobs(filters: JobFilters): Promise<number> {
	const caps = await resolveCapabilitiesForFilters(filters);
	const { whereSql, params } = buildJobWhereSql(filters, caps);
	return countJobWhere(whereSql, params);
}

/** True when filters other than `q`, `sort`, `page`, `pageSize`, `show_expired` are active. */
function hasNonQueryNarrowingFilters(filters: JobFilters): boolean {
	return Boolean(
		filters.degree_areas.length ||
			filters.education_level ||
			filters.ad_date ||
			filters.closing_on ||
			filters.posted_by ||
			filters.donor_name ||
			filters.portal ||
			filters.gender ||
			isQualificationFilterActive(filters) ||
			filters.grade ||
			isAgeFilterActive(filters) ||
			filters.place_of_posting ||
			filters.domicile.length ||
			filters.domicile_region.length ||
			filters.tag.length ||
			filters.department ||
			isCollarFilterActive(filters) ||
			filters.province != null ||
			filters.program ||
			filters.keyword ||
			filters.has_salary ||
			filters.permanent_only ||
			filters.personalized ||
			filters.women_only ||
			filters.transgender_applicable ||
			filters.disability_quota ||
			filters.minority_quota ||
			filters.min_salary != null ||
			filters.salary_from != null ||
			filters.salary_to != null
	);
}

export async function listJobs(
	filters: JobFilters,
	tracking?: JobQueryTracking,
	options?: ListJobsOptions
): Promise<ListJobsResult> {
	const caps = await resolveCapabilitiesForFilters(filters);
	const { whereSql, params } = buildJobWhereSql(filters, caps);
	const whereKey = JSON.stringify({ whereSql, params });
	const pageKey = `page=${filters.page}|pageSize=${filters.pageSize}|sort=${filters.sort}|${whereKey}`;
	const knownTotal = normalizeKnownTotal(options?.knownTotal);

	const shareable = !filters.personalized;
	let [jobs, total] = await Promise.all([
		shareable
			? cachedValue(listPageCache, pageKey, () =>
					withEdgeCache(`jobs-page:${pageKey}`, () => queryListPage(filters, whereSql, params, caps))
				)
			: queryListPage(filters, whereSql, params, caps),
		knownTotal ??
			(shareable
				? cachedValue(listCountCache, whereKey, () =>
						withEdgeCache(`jobs-count:${whereKey}`, () => countJobWhere(whereSql, params))
					)
				: countJobWhere(whereSql, params))
	]);

	let fuzzyFallbackUsed = false;
	let relaxedTotal: number | null = null;

	// Automatic pg_trgm typo fallback when exact + FTS `?q` returns 0 rows (works on both page 1 and infinite scroll).
	if (jobs.length === 0 && filters.q && filters.q.trim().length >= 4 && caps.hasPgTrgm) {
		const fuzzy = buildFuzzySearchWhereSql(filters, caps);
		const fuzzyCount = knownTotal ?? (await countJobWhere(fuzzy.whereSql, fuzzy.params));
		if (fuzzyCount > 0) {
			total = fuzzyCount;
			jobs = await queryFuzzyListPage(filters, fuzzy.whereSql, fuzzy.params);
			fuzzyFallbackUsed = true;
		}
	}

	// Zero-result filter relaxation check: tell the user if `?q` matches without other filters.
	if (total === 0 && filters.q && hasNonQueryNarrowingFilters(filters) && filters.page === 1) {
		const relaxedFilters = browseBaseFilters({
			q: filters.q,
			show_expired: filters.show_expired
		});
		const relaxed = buildJobWhereSql(relaxedFilters, caps);
		let count = await countJobWhere(relaxed.whereSql, relaxed.params);
		if (count === 0 && filters.q.trim().length >= 4 && caps.hasPgTrgm) {
			const relaxedFuzzy = buildFuzzySearchWhereSql(relaxedFilters, caps);
			count = await countJobWhere(relaxedFuzzy.whereSql, relaxedFuzzy.params);
		}
		if (count > 0) relaxedTotal = count;
	}

	const result: ListJobsResult = {
		jobs,
		total,
		page: filters.page,
		pageSize: filters.pageSize,
		totalPages: Math.max(1, Math.ceil(total / filters.pageSize)),
		fuzzyFallbackUsed,
		relaxedTotal
	};
	maybeLogJobSearch(filters, result, tracking);
	return result;
}

function buildCombinedScoreSql(
	filters: JobFilters,
	caps: SearchCapabilities,
	paramOffset: number
): { scoreSql: string; params: unknown[] } {
	const parts: string[] = [];
	const params: unknown[] = [];

	if (filters.personalized_context) {
		const p = buildPersonalizedScoreSql(filters.personalized_context, caps);
		if (p.scoreSql) {
			parts.push(shiftSqlPlaceholders(p.scoreSql, paramOffset + params.length));
			params.push(...p.params);
		}
	}

	if (filters.q) {
		const s = buildSearchScoreSql(filters.q, caps);
		if (s.scoreSql) {
			parts.push(shiftSqlPlaceholders(s.scoreSql, paramOffset + params.length));
			params.push(...s.params);
		}
	}

	if (!parts.length) return { scoreSql: '', params: [] };
	return { scoreSql: parts.length === 1 ? parts[0]! : `(${parts.join(' + ')})`, params };
}

async function queryListPage(
	filters: JobFilters,
	whereSql: string,
	whereParams: unknown[],
	caps: SearchCapabilities = DEFAULT_SEARCH_CAPABILITIES
): Promise<ListJob[]> {
	// Always paginate in Postgres. Loading all keyword matches into the Worker for
	// in-memory relevance ranking previously exceeded Cloudflare CPU/memory limits (1102).
	const limit = filters.pageSize;
	const offset = (filters.page - 1) * filters.pageSize;

	let orderBy = buildJobOrderBySql(filters.sort);
	let scoreParams: unknown[] = [];

	const wantsScore = Boolean(filters.personalized_context || filters.q);
	if (wantsScore && (filters.sort === 'newest' || filters.sort === 'relevance')) {
		const { scoreSql, params: sParams } = buildCombinedScoreSql(filters, caps, whereParams.length);
		if (scoreSql) {
			if (filters.sort === 'relevance') {
				orderBy = `ORDER BY ${scoreSql} DESC, ${ident('ad_date')} DESC NULLS LAST, ${ident('file_creation_date')} DESC NULLS LAST, ${ident('row_id')} DESC`;
			} else {
				// Keep the latest posted jobs strictly at the top; rank by relevance within the same date.
				orderBy = `ORDER BY ${ident('ad_date')} DESC NULLS LAST, ${scoreSql} DESC, ${ident('file_creation_date')} DESC NULLS LAST, ${ident('row_id')} DESC`;
			}
			scoreParams = sParams;
		}
	}

	const params = [...whereParams, ...scoreParams, limit, offset];
	const limitPh = `$${whereParams.length + scoreParams.length + 1}`;
	const offsetPh = `$${whereParams.length + scoreParams.length + 2}`;

	const rawJobs = await query<Record<string, unknown>>(
		`SELECT ${LIST_JOB_SQL_COLUMNS}
		 FROM "JobPostings"
		 ${whereSql}
		 ${orderBy}
		 LIMIT ${limitPh} OFFSET ${offsetPh}`,
		params
	);

	const jobs = rawJobs.filter(
		(job): job is Record<string, unknown> & { row_id: number; slug: string } =>
			job.row_id != null && typeof job.slug === 'string'
	);
	return toListJobs(jobs as unknown as Parameters<typeof toListJobs>[0]);
}

async function queryFuzzyListPage(
	filters: JobFilters,
	whereSql: string,
	whereParams: unknown[]
): Promise<ListJob[]> {
	const limit = filters.pageSize;
	const offset = (filters.page - 1) * filters.pageSize;
	const { scoreSql, params: scoreParams } = buildFuzzySearchScoreSql(filters.q ?? '');
	const shiftedScore = scoreSql ? shiftSqlPlaceholders(scoreSql, whereParams.length) : '';

	let orderBy = buildJobOrderBySql(filters.sort);
	if (shiftedScore && filters.sort === 'relevance') {
		orderBy = `ORDER BY ${shiftedScore} DESC, ${ident('ad_date')} DESC NULLS LAST, ${ident('row_id')} DESC`;
	} else if (shiftedScore && filters.sort === 'newest') {
		// Keep latest posted jobs at the top, tie-breaking by trigram similarity.
		orderBy = `ORDER BY ${ident('ad_date')} DESC NULLS LAST, ${shiftedScore} DESC, ${ident('row_id')} DESC`;
	}

	const params = [...whereParams, ...(shiftedScore ? scoreParams : []), limit, offset];
	const limitPh = `$${whereParams.length + (shiftedScore ? scoreParams.length : 0) + 1}`;
	const offsetPh = `$${whereParams.length + (shiftedScore ? scoreParams.length : 0) + 2}`;

	const rawJobs = await query<Record<string, unknown>>(
		`SELECT ${LIST_JOB_SQL_COLUMNS}
		 FROM "JobPostings"
		 ${whereSql}
		 ${orderBy}
		 LIMIT ${limitPh} OFFSET ${offsetPh}`,
		params
	);

	const jobs = rawJobs.filter(
		(job): job is Record<string, unknown> & { row_id: number; slug: string } =>
			job.row_id != null && typeof job.slug === 'string'
	);
	return toListJobs(jobs as unknown as Parameters<typeof toListJobs>[0]);
}

export type JobPostingRow = {
	row_id: number | null;
	slug: string;
	active: boolean | null;
	title: string | null;
	department: string | null;
	collar: string | null;
	qualification_level: number | null;
	degrees: string | null;
	degree_area: string | null;
	education_level: string | null;
	education_years: number | null;
	certifications: string | null;
	license_required: string | null;
	place_of_posting: string | null;
	domicile: string | null;
	experience: number | null;
	gender: string | null;
	is_quota_basis: boolean | null;
	disability_quota: boolean | null;
	minority_quota: boolean | null;
	salary: number | null;
	salary_estimated: number | null;
	last_date_to_apply: Date | string | null;
	application_postal_address: string | null;
	source_file: string | null;
	file_creation_date: Date | string | null;
	province: string | null;
	file_path: string | null;
	employment_type: string | null;
	application_online_address: string | null;
	ad_code: string | null;
	url: string | null;
	posted_by: string | null;
	vacancies: number | null;
	application_fee: string | null;
	challan_fee_amount: number | null;
	max_age: number | null;
	notes: string | null;
	project_program_name: string | null;
	email: string | null;
	grade: string | null;
	grade_derived: string | null;
	age_relaxation: string | null;
	min_age: number | null;
	apply_within_days: number | null;
	female_headcount: number | null;
	news_source: string | null;
	donor_name: string | null;
	male_headcount: number | null;
	disparity_quota: boolean | null;
	license_root: boolean | null;
	cloudflare_file_path: string | null;
	ad_date: Date | string | null;
	url_web_title: string | null;
	is_active: number | null;
	ad_slug: string | null;
	is_women_only_job: number | null;
	is_transgender_only_job: number | null;
};

export async function getJobBySlug(slug: string): Promise<JobPostingRow | null> {
	const key = slug.trim();
	if (!key) return null;

	const now = Date.now();
	const mem = jobSlugCache.get(key);
	if (mem && mem.expiresAt > now) {
		jobSlugCache.delete(key);
		jobSlugCache.set(key, mem);
		return mem.value;
	}

	const edge = await edgeCacheGet<JobPostingRow>(`job-slug:${key}`);
	if (edge) {
		rememberJobSlug(key, edge);
		return edge;
	}

	const rows = await query<JobPostingRow>(
		`SELECT * FROM "JobPostings" WHERE ${ident('slug')} = $1`,
		[key]
	);
	const row = rows[0] ?? null;
	// Misses stay uncached so a listing that appears moments later is visible immediately.
	if (row) {
		rememberJobSlug(key, row);
		edgeCacheSet(`job-slug:${key}`, row);
	}
	return row;
}

function rememberJobSlug(key: string, row: JobPostingRow): void {
	jobSlugCache.delete(key);
	jobSlugCache.set(key, { value: row, expiresAt: Date.now() + LIST_JOBS_TTL_MS });
	while (jobSlugCache.size > LIST_JOBS_CACHE_MAX) {
		const oldest = jobSlugCache.keys().next().value;
		if (oldest === undefined) break;
		jobSlugCache.delete(oldest);
	}
}

export async function getJobById(rowId: number): Promise<JobPostingRow | null> {
	if (!Number.isInteger(rowId) || rowId < 1) return null;
	const rows = await query<JobPostingRow>(
		`SELECT * FROM "JobPostings" WHERE ${ident('row_id')} = $1 LIMIT 1`,
		[rowId]
	);
	return rows[0] ?? null;
}

/** Unique grade_derived values from active postings, sorted A–Z (case-insensitive). */
function distinctGradesAlphabetical(values: (string | null)[]): string[] {
	const seen = new Map<string, string>();
	for (const value of values) {
		const trimmed = value?.trim();
		if (!trimmed) continue;
		const key = trimmed.toLowerCase();
		if (!seen.has(key)) seen.set(key, trimmed);
	}
	return [...seen.values()].sort((a, b) =>
		a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true })
	);
}

/** Run async work over items with a fixed concurrency pool (avoids query stampedes). */
async function mapPool<T, R>(
	items: readonly T[],
	concurrency: number,
	fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
	const results = new Array<R>(items.length);
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(concurrency, Math.max(items.length, 1)) }, async () => {
			while (next < items.length) {
				const i = next++;
				results[i] = await fn(items[i]!, i);
			}
		})
	);
	return results;
}

export async function getFilterOptions(): Promise<FilterOptions> {
	const now = Date.now();
	if (filterOptionsCache && filterOptionsCache.expiresAt > now) {
		return filterOptionsCache.data;
	}

	const activeSql = `${ident('is_active')} = 1`;
	const [degree_areas, degrees, education_levels, places, domiciles, gradeRows, salaryAgg] =
		await Promise.all([
			rankActiveMultiValueParts('degree_area', FILTER_OPTIONS_CAP),
			rankActiveMultiValueParts('degrees', FILTER_OPTIONS_CAP),
			rankActiveMultiValueParts('education_level', FILTER_OPTIONS_CAP),
			rankActiveMultiValueParts('place_of_posting', FILTER_OPTIONS_CAP),
			distinctActiveMultiValueParts('domicile'),
			query<{ grade_derived: string | null }>(
				`SELECT ${ident('grade_derived')}
				 FROM "JobPostings"
				 WHERE ${activeSql} AND ${ident('grade_derived')} IS NOT NULL
				 GROUP BY ${ident('grade_derived')}`
			),
			query<{ salary_max: number | null }>(
				`SELECT MAX(${ident('salary_estimated')})::int AS salary_max
				 FROM "JobPostings"
				 WHERE ${activeSql} AND ${ident('salary_estimated')} IS NOT NULL`
			)
		]);

	const data: FilterOptions = {
		degree_areas,
		degrees,
		specializations: [...DEGREE_SPECIALIZATIONS],
		education_levels,
		grades: distinctGradesAlphabetical(gradeRows.map((r) => r.grade_derived)),
		places,
		domiciles,
		portals: [...PORTAL_OPTIONS],
		salary_max: salaryAgg[0]?.salary_max ?? 0
	};

	filterOptionsCache = { data, expiresAt: now + FILTER_OPTIONS_TTL_MS };
	return data;
}

/**
 * Unique `last_date_to_apply` values for active jobs in the next 45 days (ascending).
 * Cached briefly so the Closing On filter dropdown stays cheap.
 */
export async function getClosingOnDates(): Promise<string[]> {
	const now = Date.now();
	if (closingOnDatesCache && closingOnDatesCache.expiresAt > now) {
		return closingOnDatesCache.data;
	}

	const startOfToday = new Date();
	startOfToday.setUTCHours(0, 0, 0, 0);

	const endOfWindow = new Date(startOfToday);
	endOfWindow.setUTCDate(endOfWindow.getUTCDate() + 45);

	const data = await withEdgeCache('closing-on-dates', async () => {
		const rows = await query<{ last_date_to_apply: Date }>(
			`SELECT ${ident('last_date_to_apply')}
			 FROM "JobPostings"
			 WHERE ${ident('is_active')} = 1
			   AND ${ident('last_date_to_apply')} IS NOT NULL
			   AND ${ident('last_date_to_apply')} >= $1::date
			   AND ${ident('last_date_to_apply')} <= $2::date
			 GROUP BY ${ident('last_date_to_apply')}
			 ORDER BY ${ident('last_date_to_apply')} ASC`,
			[startOfToday, endOfWindow]
		);

		return rows
			.map((row) => toDateKey(row.last_date_to_apply))
			.filter((key): key is string => key != null);
	});

	closingOnDatesCache = { data, expiresAt: now + FILTER_OPTIONS_TTL_MS };
	return data;
}

/**
 * Unique `ad_date` values for active jobs (newest first), limited to the last 14 dates.
 * Cached briefly so the Posted On filter dropdown stays cheap.
 */
export async function getPostedOnDates(): Promise<string[]> {
	const now = Date.now();
	if (postedOnDatesCache && postedOnDatesCache.expiresAt > now) {
		return postedOnDatesCache.data;
	}

	const data = await withEdgeCache('posted-on-dates', async () => {
		const rows = await query<{ ad_date: Date }>(
			`SELECT ${ident('ad_date')}
			 FROM "JobPostings"
			 WHERE ${ident('is_active')} = 1 AND ${ident('ad_date')} IS NOT NULL
			 GROUP BY ${ident('ad_date')}
			 ORDER BY ${ident('ad_date')} DESC
			 LIMIT 14`
		);

		return rows
			.map((row) => toDateKey(row.ad_date))
			.filter((key): key is string => key != null);
	});

	postedOnDatesCache = { data, expiresAt: now + FILTER_OPTIONS_TTL_MS };
	return data;
}

/** Baseline filters for browse counts — active, non-expired postings only. */
function browseBaseFilters(partial: Partial<JobFilters> = {}): JobFilters {
	return {
		degree_areas: [],
		education_level: null,
		ad_date: null,
		closing_on: null,
		posted_by: null,
		donor_name: null,
		portal: null,
		gender: null,
		qualification: [],
		qualification_from: null,
		qualification_to: null,
		grade: null,
		age: null,
		age_from: null,
		age_to: null,
		include_no_max_age: true,
		age_max: null,
		place_of_posting: null,
		domicile: [],
		domicile_region: [],
		tag: [],
		department: null,
		collar: [],
		province: null,
		program: null,
		keyword: null,
		q: null,
		has_salary: false,
		permanent_only: false,
		personalized: false,
		exclude_female_only: false,
		personalized_degree_terms: [],
		women_only: false,
		transgender_applicable: false,
		disability_quota: false,
		minority_quota: false,
		min_salary: null,
		salary_from: null,
		salary_to: null,
		show_expired: false,
		sort: 'newest',
		page: 1,
		pageSize: DEFAULT_PAGE_SIZE,
		...partial
	};
}

async function countJobsMatching(partial: Partial<JobFilters>): Promise<number> {
	return countJobs(browseBaseFilters(partial));
}

/**
 * Education, gender, specialization, posted-by, ad-date, and donor links
 * for the browse sidebar, each with an active (non-expired) job count. Cached briefly.
 */
export async function getBrowseByCategoryData(): Promise<BrowseByCategoryData> {
	const now = Date.now();
	if (browseCountsCache && browseCountsCache.expiresAt > now) {
		return browseCountsCache.data;
	}

	const { whereSql, params: browseParams } = buildJobWhereSql(browseBaseFilters());
	const countConcurrency = 2;

	const andNotNull = (column: string) =>
		whereSql
			? `${whereSql} AND ${ident(column)} IS NOT NULL`
			: `WHERE ${ident(column)} IS NOT NULL`;

	const [adDateGroups, postedByGroups, donorGroups, educationLevelParts, degreeAreaParts, degreeParts] =
		await Promise.all([
			query<{ ad_date: Date | null; count: number }>(
				`SELECT ${ident('ad_date')}, COUNT(*)::int AS count
				 FROM "JobPostings"
				 ${andNotNull('ad_date')}
				 GROUP BY ${ident('ad_date')}
				 ORDER BY ${ident('ad_date')} DESC
				 LIMIT 14`,
				browseParams
			).catch(() => [] as { ad_date: Date | null; count: number }[]),
			query<{ posted_by: string | null; count: number }>(
				`SELECT ${ident('posted_by')}, COUNT(*)::int AS count
				 FROM "JobPostings"
				 ${andNotNull('posted_by')}
				 GROUP BY ${ident('posted_by')}
				 ORDER BY count DESC
				 LIMIT $${browseParams.length + 1}`,
				[...browseParams, FILTER_OPTIONS_CAP]
			).catch(() => [] as { posted_by: string | null; count: number }[]),
			query<{ donor_name: string | null; count: number }>(
				`SELECT ${ident('donor_name')}, COUNT(*)::int AS count
				 FROM "JobPostings"
				 ${andNotNull('donor_name')}
				 GROUP BY ${ident('donor_name')}
				 ORDER BY count DESC
				 LIMIT $${browseParams.length + 1}`,
				[...browseParams, FILTER_OPTIONS_CAP]
			).catch(() => [] as { donor_name: string | null; count: number }[]),
			countActiveMultiValueParts('education_level', { cap: FILTER_OPTIONS_CAP }),
			countActiveMultiValueParts('degree_area', { cap: FILTER_OPTIONS_CAP }),
			countActiveMultiValueParts('degrees', { cap: FILTER_OPTIONS_CAP })
		]);

	const educationLevels: BrowseEducationLink[] = educationLevelParts.map((row) => ({
		label: row.label,
		count: row.count
	}));

	const degreeAreaByLabel = new Map<string, { label: string; count: number }>();
	for (const row of [...degreeAreaParts, ...degreeParts]) {
		const key = row.label.toLowerCase();
		const existing = degreeAreaByLabel.get(key);
		if (!existing || row.count > existing.count) {
			degreeAreaByLabel.set(key, { label: row.label, count: row.count });
		}
	}
	const degreeAreas: BrowseDegreeAreaLink[] = [...degreeAreaByLabel.values()]
		.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
		.slice(0, FILTER_OPTIONS_CAP)
		.filter((item) => item.count > 0);

	const interestChildren = JOB_INTEREST_TAXONOMY.flatMap((branch) =>
		branch.children.map((child) => ({ branch: branch.label, child }))
	);

	const [genders, interestCounts, tagCountMap] = await Promise.all([
		mapPool(GENDER_BROWSE_LINKS, countConcurrency, async (item) => ({
			value: item.value,
			label: item.label,
			count: await countJobsMatching({ gender: item.value })
		})),
		mapPool(interestChildren, countConcurrency, async ({ child }) => ({
			label: child.label,
			degree_areas: child.degree_areas,
			education_level: child.education_level,
			q: child.q,
			count: await countJobsMatching({
				degree_areas: child.degree_areas ?? [],
				education_level: child.education_level ?? null,
				q: child.q ?? null
			})
		})),
		getTagCountsBySlugs(getJobCategoryTags().map((tag) => tag.slug))
	]);

	// Rebuild job-interest tree from flat counted children (preserve taxonomy order).
	let interestOffset = 0;
	const jobInterestTree: BrowseJobInterestBranch[] = JOB_INTEREST_TAXONOMY.map((branch) => {
		const children = branch.children.map((_, i) => {
			const counted = interestCounts[interestOffset + i]!;
			return {
				label: counted.label,
				degree_areas: counted.degree_areas,
				education_level: counted.education_level,
				q: counted.q,
				count: counted.count
			};
		});
		interestOffset += branch.children.length;
		return {
			label: branch.label,
			count: children.reduce((sum, child) => sum + child.count, 0),
			children: children.filter((child) => child.count > 0)
		};
	});

	const adDates = adDateGroups
		.map((row) => {
			const value = toDateKey(row.ad_date);
			if (!value) return null;
			return {
				value,
				label: formatDateLabel(value) ?? value,
				count: row.count
			};
		})
		.filter((row): row is BrowseAdDateLink => Boolean(row));

	const postedBy = postedByGroups
		.map((row) => {
			const label = row.posted_by?.trim();
			if (!label) return null;
			return { label, count: row.count };
		})
		.filter((row): row is BrowsePostedByLink => Boolean(row));

	const donors = donorGroups
		.map((row) => {
			const label = row.donor_name?.trim();
			if (!label || label.toUpperCase() === 'NA' || label === '-') return null;
			return { label, count: row.count };
		})
		.filter((row): row is BrowseDonorLink => Boolean(row));

	const topTags = getJobCategoryTags()
		.map((tag) => ({
			slug: tag.slug,
			label: tag.label,
			count: tagCountMap[tag.slug] ?? 0
		}))
		.filter((t) => t.count > 0)
		.sort((a, b) => b.count - a.count)
		.slice(0, 12);

	const data: BrowseByCategoryData = {
		adDates,
		postedBy,
		donors,
		genders,
		degreeAreas,
		educationLevels,
		jobInterestTree: jobInterestTree.filter((branch) => branch.children.length > 0),
		topTags
	};
	browseCountsCache = { data, expiresAt: now + BROWSE_COUNTS_TTL_MS };
	return data;
}

function shiftSqlPlaceholders(sql: string, offset: number): string {
	if (!offset) return sql;
	return sql.replace(/\$(\d+)/g, (_, n: string) => `$${Number(n) + offset}`);
}

/** Same portal predicate as `buildJobWhereSql`, bound on `match`. */
function portalCountClause(label: string, match: SqlBuilder): string {
	const portal = JOB_PORTAL_BY_LABEL.get(label);
	if (portal?.postedByMatch) {
		return `${ident('posted_by')} = ${match.param(portal.postedByMatch)}`;
	}
	return ilikeContains(ident('url_web_title'), portal?.urlWebTitleMatch ?? label, match);
}

/** One scan for every portal count. Matches `countJobs(browseBaseFilters({ portal }))`. */
async function queryPortalJobCounts(): Promise<PortalJobCount[]> {
	if (PORTAL_OPTIONS.length === 0) return [];

	const base = buildJobWhereSql(browseBaseFilters());
	const match = new SqlBuilder();
	const selectList = PORTAL_OPTIONS.map(
		(label, index) => `COUNT(*) FILTER (WHERE ${portalCountClause(label, match)})::int AS c${index}`
	).join(', ');
	const rows = await query<Record<string, number | string>>(
		`SELECT ${shiftSqlPlaceholders(selectList, base.params.length)}
		 FROM "JobPostings"
		 ${base.whereSql}`,
		[...base.params, ...match.params]
	);
	const row = rows[0] ?? {};
	return PORTAL_OPTIONS.map((label, index) => ({
		label,
		count: Number(row[`c${index}`] ?? 0)
	}));
}

/** Active job counts per official portal label (matches Job Portal filter options). Cached briefly. */
export async function getPortalJobCounts(): Promise<PortalJobCount[]> {
	const now = Date.now();
	if (portalCountsCache && portalCountsCache.expiresAt > now) {
		return portalCountsCache.data;
	}

	const data = await withEdgeCache('portal-job-counts', () => queryPortalJobCounts());
	portalCountsCache = { data, expiresAt: now + BROWSE_COUNTS_TTL_MS };
	return data;
}

export {
	filtersToSearchParams,
	filtersToHref,
	badgeFilterHref,
	isJobExpired,
	isClosingSoon,
	formatAgeRange
} from '$lib/jobs-utils';

export { eligibilityFiltersActive } from '$lib/jobs-utils';
