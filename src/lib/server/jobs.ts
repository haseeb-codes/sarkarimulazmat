import type { Prisma } from '$lib/server/generated/prisma/client';
import db from '$lib/server/db';
import { logSearch } from '$lib/server/search-log';
import type { JobQueryTracking } from '$lib/server/request-context';
import {
	getJobCategoryPage,
	getJobCategoryTags
} from '$lib/job-category-pages';
import { getDomicileRegion, selectedDomicileRegions } from '$lib/domicile-regions';
import { buildJobCategoryTagWhere, getTagCountsBySlugs } from '$lib/server/job-category-jobs';
import { DEGREE_SPECIALIZATIONS } from '$lib/degree-specializations';
import { PORTAL_OPTIONS } from '$lib/filter-static-options';
import { JOB_PORTAL_BY_LABEL } from '$lib/job-portals';
import { LIST_JOB_SELECT, toListJobs, type ListJob } from '$lib/server/job-list-dto';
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
	expandGradeFilter,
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
};

export type ListJobsOptions = {
	/** When set (e.g. infinite scroll), skip the expensive COUNT and reuse this total. */
	knownTotal?: number;
};

const listJobsCache = new Map<string, { data: ListJobsResult; expiresAt: number }>();
const listJobsInflight = new Map<string, Promise<ListJobsResult>>();

/**
 * Cache key for a list page. Embeds the built WHERE so unknown / personalized filters
 * never share a slot with a different query.
 */
function listJobsCacheKey(filters: JobFilters): string {
	const where = JSON.stringify(buildJobWhere(filters));
	return `page=${filters.page}|pageSize=${filters.pageSize}|sort=${filters.sort}|where=${where}`;
}

function readListJobsCache(key: string): ListJobsResult | null {
	const entry = listJobsCache.get(key);
	if (!entry) return null;
	if (entry.expiresAt <= Date.now()) {
		listJobsCache.delete(key);
		return null;
	}
	// Refresh LRU order
	listJobsCache.delete(key);
	listJobsCache.set(key, entry);
	return entry.data;
}

function writeListJobsCache(key: string, data: ListJobsResult): void {
	if (listJobsCache.has(key)) listJobsCache.delete(key);
	listJobsCache.set(key, { data, expiresAt: Date.now() + LIST_JOBS_TTL_MS });
	while (listJobsCache.size > LIST_JOBS_CACHE_MAX) {
		const oldest = listJobsCache.keys().next().value;
		if (oldest == null) break;
		listJobsCache.delete(oldest);
	}
}

function withKnownTotal(data: ListJobsResult, knownTotal?: number): ListJobsResult {
	if (knownTotal == null || !Number.isFinite(knownTotal) || knownTotal < 0) return data;
	const total = Math.floor(knownTotal);
	if (data.total === total) return data;
	return {
		...data,
		total,
		totalPages: Math.max(1, Math.ceil(total / data.pageSize))
	};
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

/** Text columns searched by the drawer keyword filter. */
const PRIMARY_KEYWORD_FIELDS = [
	'title',
	'department',
	'project_program_name'
] as const satisfies readonly (keyof Prisma.JobPostingsWhereInput)[];

/** Text columns searched by the global `q` keyword (partial substring, case-insensitive). */
const SEARCHABLE_TEXT_FIELDS = [
	'title',
	'department',
	'project_program_name',
	'posted_by',
	'employment_type',
	'grade',
	'degrees',
	'degree_area',
	'donor_name',
	'application_postal_address'
] as const satisfies readonly (keyof Prisma.JobPostingsWhereInput)[];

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
	const sort: JobSort =
		sortParam === 'closing_soon' ? 'closing_soon' : sortParam === 'salary' ? 'salary' : 'newest';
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
		personalized: effectiveUrl.searchParams.get('personalized') === '1',
		exclude_female_only: false,
		personalized_degree_terms: [],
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

type KeywordField =
	| (typeof SEARCHABLE_TEXT_FIELDS)[number]
	| (typeof PRIMARY_KEYWORD_FIELDS)[number];

function partialMatchInField(field: KeywordField, term: string): Prisma.JobPostingsWhereInput {
	return { [field]: { contains: term, mode: 'insensitive' as const } };
}

function buildKeywordWhereForFields(
	fields: readonly KeywordField[],
	q: string
): Prisma.JobPostingsWhereInput {
	const phrase = q.trim();
	if (!phrase) return { OR: [] };

	const or: Prisma.JobPostingsWhereInput[] = [
		{
			OR: fields.map((field) => partialMatchInField(field, phrase))
		}
	];

	const tokens = phrase
		.split(/\s+/)
		.map((token) => token.trim())
		.filter(Boolean);
	if (tokens.length > 1) {
		or.push({
			OR: fields.map((field) => ({
				AND: tokens.map((token) => partialMatchInField(field, token))
			})) as Prisma.JobPostingsWhereInput[]
		});
	}

	return { OR: or };
}

/** Match when the query appears as a contiguous substring in any searchable column. */
function partialPhraseInAnyField(phrase: string): Prisma.JobPostingsWhereInput {
	return {
		OR: SEARCHABLE_TEXT_FIELDS.map((field) => partialMatchInField(field, phrase))
	};
}

/**
 * Multi-word fallback: every token must partially match within the same column
 * (avoids cross-field token pairing that made results too broad).
 */
function partialTokensInSameField(phrase: string): Prisma.JobPostingsWhereInput | null {
	const tokens = phrase
		.split(/\s+/)
		.map((token) => token.trim())
		.filter(Boolean);
	if (tokens.length <= 1) return null;

	return {
		OR: SEARCHABLE_TEXT_FIELDS.map((field) => ({
			AND: tokens.map((token) => partialMatchInField(field, token))
		})) as Prisma.JobPostingsWhereInput[]
	};
}

function buildKeywordWhere(q: string): Prisma.JobPostingsWhereInput {
	const phrase = q.trim();
	if (!phrase) return { OR: [] };

	const or: Prisma.JobPostingsWhereInput[] = [partialPhraseInAnyField(phrase)];
	const sameField = partialTokensInSameField(phrase);
	if (sameField) or.push(sameField);

	return { OR: or };
}

/** Match a gender kind without treating "female" as "male". */
function genderMatchWhere(kind: GenderKind): Prisma.JobPostingsWhereInput {
	if (kind === 'male') {
		return {
			OR: [
				{ gender: { equals: 'male', mode: 'insensitive' } },
				{ gender: { equals: 'm', mode: 'insensitive' } },
				{ gender: { startsWith: 'male,', mode: 'insensitive' } },
				{ gender: { contains: ', male', mode: 'insensitive' } },
				{ gender: { contains: ',male', mode: 'insensitive' } }
			]
		};
	}
	if (kind === 'female') {
		return {
			OR: [
				{ gender: { contains: 'female', mode: 'insensitive' } },
				{ gender: { equals: 'f', mode: 'insensitive' } },
				{ gender: { startsWith: 'f,', mode: 'insensitive' } },
				{ gender: { contains: ', f', mode: 'insensitive' } }
			]
		};
	}
	return { gender: { contains: 'trans', mode: 'insensitive' } };
}

/** Only postings marked active in source data (`is_active = 1`). */
export const IS_ACTIVE_JOB: Prisma.JobPostingsWhereInput = { is_active: 1 };

export function buildJobWhere(filters: JobFilters): Prisma.JobPostingsWhereInput {
	const and: Prisma.JobPostingsWhereInput[] = [];

	// Active-only unless "Include Expired Job" is on (`show_expired`).
	if (!filters.show_expired) {
		and.push(IS_ACTIVE_JOB);
	}
	and.push({ row_id: { not: null } });

	// Specialization / degrees — comma-delimited strings; match any selected value
	if (filters.degree_areas.length) {
		const degreeOr: Prisma.JobPostingsWhereInput[] = [];
		for (const area of filters.degree_areas) {
			degreeOr.push(
				{ degree_area: { contains: area, mode: 'insensitive' } },
				{ degrees: { contains: area, mode: 'insensitive' } }
			);
		}
		and.push({ OR: degreeOr });
	}

	// Personalized fuzzy degree match (profile degree_title / degree_specialization)
	if (filters.personalized_degree_terms.length) {
		const fuzzyOr: Prisma.JobPostingsWhereInput[] = [];
		for (const term of filters.personalized_degree_terms) {
			const phrase = term.trim();
			if (!phrase) continue;
			fuzzyOr.push(
				{ degree_area: { contains: phrase, mode: 'insensitive' } },
				{ degrees: { contains: phrase, mode: 'insensitive' } }
			);
		}
		if (fuzzyOr.length) {
			and.push({ OR: fuzzyOr });
		}
	}

	// Education level — free-text with casing variance; contains is more reliable than exact
	if (filters.education_level) {
		and.push({
			education_level: { contains: filters.education_level, mode: 'insensitive' }
		});
	}

	if (isQualificationFilterActive(filters)) {
		and.push({
			qualification_level: { in: selectedQualificationLevels(filters) }
		});
	}

	if (filters.ad_date) {
		and.push({ ad_date: new Date(`${filters.ad_date}T00:00:00.000Z`) });
	}

	if (filters.closing_on) {
		and.push({ last_date_to_apply: new Date(`${filters.closing_on}T00:00:00.000Z`) });
	}

	if (filters.posted_by) {
		and.push({ posted_by: { equals: filters.posted_by, mode: 'insensitive' } });
	}

	if (filters.donor_name) {
		and.push({ donor_name: { equals: filters.donor_name, mode: 'insensitive' } });
	}

	if (filters.portal) {
		const portal = JOB_PORTAL_BY_LABEL.get(filters.portal);
		if (portal?.postedByMatch) {
			and.push({ posted_by: { equals: portal.postedByMatch } });
		} else {
			const portalMatch = portal?.urlWebTitleMatch ?? filters.portal;
			and.push({ url_web_title: { contains: portalMatch, mode: 'insensitive' } });
		}
	}

	if (filters.gender) {
		and.push(genderMatchWhere(filters.gender));
	}

	// Grade — group keys expand to several grade_derived values; single values match exactly
	if (filters.grade) {
		const grades = expandGradeFilter(filters.grade);
		and.push(
			grades.length === 1
				? {
						OR: [
							{ grade_derived: { equals: grades[0], mode: 'insensitive' } },
							{ grade: { equals: grades[0], mode: 'insensitive' } }
						]
					}
				: { grade_derived: { in: grades } }
		);
	}

	// Age: show jobs with no age limit, or where the user meets min/max requirements.
	if (filters.age != null) {
		const userAge = clampAgeFilter(filters.age);
		and.push({
			OR: [
				{ AND: [{ min_age: null }, { max_age: null }] },
				{
					AND: [
						{ OR: [{ min_age: null }, { min_age: { lte: userAge } }] },
						{ OR: [{ max_age: null }, { max_age: { gte: userAge } }] }
					]
				}
			]
		});
	}

	if (filters.place_of_posting) {
		and.push({
			place_of_posting: { contains: filters.place_of_posting, mode: 'insensitive' }
		});
	}

	if (filters.domicile.length) {
		and.push({
			OR: filters.domicile.map((value) => ({
				domicile: { contains: value, mode: 'insensitive' as const }
			}))
		});
	}

	if (filters.domicile_region.length) {
		const regionOr: Prisma.JobPostingsWhereInput[] = [];
		let includeOpenToAll = false;
		for (const key of filters.domicile_region) {
			const region = getDomicileRegion(key);
			if (!region) continue;
			regionOr.push({ [region.column]: 1 });
			// Specific domicile also matches ads open to any domicile.
			if (region.key !== 'any') includeOpenToAll = true;
		}
		if (includeOpenToAll) regionOr.push({ domicile_any: 1 });
		if (regionOr.length) and.push({ OR: regionOr });
	}

	if (filters.tag.length) {
		const tagOr: Prisma.JobPostingsWhereInput[] = [];
		for (const slug of filters.tag) {
			const category = getJobCategoryPage(slug);
			if (category) {
				tagOr.push(
					buildJobCategoryTagWhere(category, { closing_on: filters.closing_on })
				);
			}
		}
		if (tagOr.length) and.push({ OR: tagOr });
	}

	if (filters.department) {
		and.push({ department: { equals: filters.department, mode: 'insensitive' } });
	}

	if (filters.program) {
		and.push({
			project_program_name: { contains: filters.program, mode: 'insensitive' }
		});
	}

	if (isCollarFilterActive(filters)) {
		const collars = selectedCollars(filters);
		and.push({
			OR: collars.map((level) => ({
				collar: { equals: level, mode: 'insensitive' as const }
			}))
		});
	}

	if (filters.province != null) {
		and.push({ province: filters.province });
	}

	if (filters.keyword) {
		and.push(buildKeywordWhereForFields(PRIMARY_KEYWORD_FIELDS, filters.keyword));
	}

	if (filters.q) {
		and.push(buildKeywordWhere(filters.q));
	}

	const salaryFrom = filters.salary_from ?? filters.min_salary;
	const salaryTo = filters.salary_to;
	if (salaryFrom != null || salaryTo != null) {
		const listed: Prisma.JobPostingsWhereInput = {
			salary_estimated: {
				...(salaryFrom != null && salaryFrom > 0 ? { gte: salaryFrom } : {}),
				...(salaryTo != null ? { lte: salaryTo } : {})
			}
		};
		if (salaryFrom == null || salaryFrom <= 0) {
			and.push({ OR: [listed, { salary_estimated: null }] });
		} else {
			and.push(listed);
		}
	} else if (filters.has_salary) {
		and.push({ salary: { not: null } });
	}

	if (filters.permanent_only) {
		and.push({ employment_type: { equals: 'Permanent', mode: 'insensitive' } });
	}

	// Male profile (personalized): hide female-only / women-only postings; keep male, both, or unspecified.
	if (filters.exclude_female_only) {
		const maleEligible = genderMatchWhere('male');
		and.push({
			AND: [
				{
					OR: [{ is_women_only_job: null }, { is_women_only_job: { not: 1 } }]
				},
				{
					OR: [
						{ gender: null },
						{ gender: { equals: '' } },
						...(Array.isArray(maleEligible.OR) ? maleEligible.OR : [maleEligible]),
						{
							AND: [
								{ NOT: { gender: { contains: 'female', mode: 'insensitive' } } },
								{ NOT: { gender: { equals: 'f', mode: 'insensitive' } } },
								{ NOT: { gender: { startsWith: 'f,', mode: 'insensitive' } } },
								{ NOT: { gender: { contains: ', f', mode: 'insensitive' } } },
								{ NOT: { gender: { contains: 'trans', mode: 'insensitive' } } }
							]
						}
					]
				}
			]
		});
	}

	if (filters.women_only) {
		and.push({ gender: { contains: 'Female', mode: 'insensitive' } });
	}

	if (filters.transgender_applicable) {
		and.push({ gender: { contains: 'Transgender', mode: 'insensitive' } });
	}

	if (filters.disability_quota) {
		and.push({ disability_quota: true });
	}

	if (filters.minority_quota) {
		and.push({ minority_quota: true });
	}

	// last_date_to_apply is DateTime (@db.Date) — compare with a Date, not a YYYY-MM-DD string
	if (!filters.show_expired) {
		const startOfToday = new Date();
		startOfToday.setUTCHours(0, 0, 0, 0);
		and.push({
			OR: [{ last_date_to_apply: null }, { last_date_to_apply: { gte: startOfToday } }]
		});
	}

	return { AND: and };
}

function buildOrderBy(sort: JobSort): Prisma.JobPostingsOrderByWithRelationInput[] {
	if (sort === 'closing_soon') {
		return [{ last_date_to_apply: { sort: 'asc', nulls: 'last' } }, { row_id: 'desc' }];
	}
	if (sort === 'salary') {
		return [{ salary_estimated: { sort: 'desc', nulls: 'last' } }, { row_id: 'desc' }];
	}
	return [
		{ ad_date: { sort: 'desc', nulls: 'last' } },
		{ file_creation_date: { sort: 'desc', nulls: 'last' } },
		{ row_id: 'desc' }
	];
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

/** Total matching jobs for the current filters — independent of pagination / row fetch. */
export async function countJobs(filters: JobFilters): Promise<number> {
	return db.jobPostings.count({ where: buildJobWhere(filters) });
}

export async function listJobs(
	filters: JobFilters,
	tracking?: JobQueryTracking,
	options?: ListJobsOptions
): Promise<ListJobsResult> {
	const cacheKey = listJobsCacheKey(filters);
	const cached = readListJobsCache(cacheKey);
	if (cached) return withKnownTotal(cached, options?.knownTotal);

	const inflight = listJobsInflight.get(cacheKey);
	if (inflight) {
		const data = await inflight;
		return withKnownTotal(data, options?.knownTotal);
	}

	const pending = queryListJobs(filters, options)
		.then((data) => {
			writeListJobsCache(cacheKey, data);
			listJobsInflight.delete(cacheKey);
			maybeLogJobSearch(filters, data, tracking);
			return data;
		})
		.catch((err) => {
			listJobsInflight.delete(cacheKey);
			throw err;
		});
	listJobsInflight.set(cacheKey, pending);
	const result = await pending;
	return withKnownTotal(result, options?.knownTotal);
}

async function queryListJobs(
	filters: JobFilters,
	options?: ListJobsOptions
): Promise<ListJobsResult> {
	const where = buildJobWhere(filters);
	const skip = (filters.page - 1) * filters.pageSize;

	// Always paginate in Postgres. Loading all keyword matches into the Worker for
	// in-memory relevance ranking previously exceeded Cloudflare CPU/memory limits (1102).
	const knownTotal =
		options?.knownTotal != null &&
		Number.isFinite(options.knownTotal) &&
		options.knownTotal >= 0
			? Math.floor(options.knownTotal)
			: null;

	const rawJobsPromise = db.jobPostings.findMany({
		where,
		orderBy: buildOrderBy(filters.sort),
		skip,
		take: filters.pageSize,
		select: LIST_JOB_SELECT
	});

	const [rawJobs, total] = await Promise.all([
		rawJobsPromise,
		knownTotal != null ? Promise.resolve(knownTotal) : db.jobPostings.count({ where })
	]);

	const jobs = rawJobs.filter(
		(job): job is (typeof rawJobs)[number] & { row_id: number } => job.row_id != null
	);

	return {
		jobs: toListJobs(jobs),
		total,
		page: filters.page,
		pageSize: filters.pageSize,
		totalPages: Math.max(1, Math.ceil(total / filters.pageSize))
	};
}

export async function getJobBySlug(slug: string) {
	const key = slug.trim();
	if (!key) return null;
	return db.jobPostings.findUnique({ where: { slug: key } });
}

export async function getJobById(rowId: number) {
	if (!Number.isInteger(rowId) || rowId < 1) return null;
	return db.jobPostings.findFirst({ where: { row_id: rowId } });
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

	// Multi-value CSV fields: aggregate in Postgres (Prisma cannot unnest). Grades use groupBy.
	const [degree_areas, degrees, education_levels, places, domiciles, gradeRows, salaryAgg] =
		await Promise.all([
			rankActiveMultiValueParts('degree_area', FILTER_OPTIONS_CAP),
			rankActiveMultiValueParts('degrees', FILTER_OPTIONS_CAP),
			rankActiveMultiValueParts('education_level', FILTER_OPTIONS_CAP),
			rankActiveMultiValueParts('place_of_posting', FILTER_OPTIONS_CAP),
			distinctActiveMultiValueParts('domicile'),
			db.jobPostings.groupBy({
				by: ['grade_derived'],
				where: {
					AND: [IS_ACTIVE_JOB, { grade_derived: { not: null } }]
				}
			}),
			db.jobPostings.aggregate({
				where: {
					AND: [IS_ACTIVE_JOB, { salary_estimated: { not: null } }]
				},
				_max: { salary_estimated: true }
			})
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
		salary_max: salaryAgg._max.salary_estimated ?? 0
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

	const rows = await db.jobPostings.groupBy({
		by: ['last_date_to_apply'],
		where: {
			AND: [
				IS_ACTIVE_JOB,
				{
					last_date_to_apply: {
						not: null,
						gte: startOfToday,
						lte: endOfWindow
					}
				}
			]
		},
		orderBy: { last_date_to_apply: 'asc' }
	});

	const data = rows
		.map((row) => toDateKey(row.last_date_to_apply))
		.filter((key): key is string => key != null);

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

	const rows = await db.jobPostings.groupBy({
		by: ['ad_date'],
		where: {
			AND: [IS_ACTIVE_JOB, { ad_date: { not: null } }]
		},
		orderBy: { ad_date: 'desc' },
		take: 14
	});

	const data = rows
		.map((row) => toDateKey(row.ad_date))
		.filter((key): key is string => key != null);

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
	return db.jobPostings.count({ where: buildJobWhere(browseBaseFilters(partial)) });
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

	const browseWhere = buildJobWhere(browseBaseFilters());
	const countConcurrency = 2;

	const [adDateGroups, postedByGroups, donorGroups, educationLevelParts, degreeAreaParts, degreeParts] =
		await Promise.all([
			db.jobPostings
				.groupBy({
					by: ['ad_date'],
					where: {
						AND: [browseWhere, { ad_date: { not: null } }]
					},
					_count: { _all: true },
					orderBy: { ad_date: 'desc' },
					take: 14
				})
				.catch(() => [] as { ad_date: Date | null; _count: { _all: number } }[]),
			db.jobPostings
				.groupBy({
					by: ['posted_by'],
					where: {
						AND: [browseWhere, { posted_by: { not: null } }]
					},
					_count: { _all: true },
					orderBy: { _count: { posted_by: 'desc' } },
					take: FILTER_OPTIONS_CAP
				})
				.catch(() => [] as { posted_by: string | null; _count: { _all: number } }[]),
			db.jobPostings
				.groupBy({
					by: ['donor_name'],
					where: {
						AND: [browseWhere, { donor_name: { not: null } }]
					},
					_count: { _all: true },
					orderBy: { _count: { donor_name: 'desc' } },
					take: FILTER_OPTIONS_CAP
				})
				.catch(() => [] as { donor_name: string | null; _count: { _all: number } }[]),
			// CSV fields: DB-level unnest counts (avoids N× countJobsMatching + JS frequencyRank).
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
				count: row._count._all
			};
		})
		.filter((row): row is BrowseAdDateLink => Boolean(row));

	const postedBy = postedByGroups
		.map((row) => {
			const label = row.posted_by?.trim();
			if (!label) return null;
			return { label, count: row._count._all };
		})
		.filter((row): row is BrowsePostedByLink => Boolean(row));

	const donors = donorGroups
		.map((row) => {
			const label = row.donor_name?.trim();
			if (!label || label.toUpperCase() === 'NA' || label === '-') return null;
			return { label, count: row._count._all };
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

/** Active job counts per official portal label (matches Job Portal filter options). Cached briefly. */
export async function getPortalJobCounts(): Promise<PortalJobCount[]> {
	const now = Date.now();
	if (portalCountsCache && portalCountsCache.expiresAt > now) {
		return portalCountsCache.data;
	}

	const data: PortalJobCount[] = new Array(PORTAL_OPTIONS.length);
	const concurrency = 2;
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(concurrency, PORTAL_OPTIONS.length) }, async () => {
			while (next < PORTAL_OPTIONS.length) {
				const i = next++;
				const label = PORTAL_OPTIONS[i]!;
				data[i] = {
					label,
					count: await countJobsMatching({ portal: label })
				};
			}
		})
	);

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
