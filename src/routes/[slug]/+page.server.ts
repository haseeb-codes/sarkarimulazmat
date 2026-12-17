import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getJobCategoryPage } from '$lib/job-category-pages';
import { loadJobCategoryJobs, TAG_SHARE_PAGE_SIZE } from '$lib/server/job-category-jobs';
import { parseSocialImagePage } from '$lib/social-job-images';
import { query } from '$lib/server/db';
import {
	listJobs,
	getClosingOnDates,
	getPostedOnDates,
	parseJobFilters,
	type JobFilters
} from '$lib/server/jobs';
import { jobFiltersSnapshot } from '$lib/server/filters-snapshot';
import { applyPersonalizedFilters } from '$lib/server/personalized-jobs';
import { jobQueryTrackingFromLocals } from '$lib/server/request-context';
import {
	isAgeFilterActive,
	repairedPathnameSearch,
	selectedDomiciles,
	selectedQualificationLevels,
	toDateKey
} from '$lib/jobs-utils';

type CategoryPageRow = {
	slug: string;
	title: string;
	h1: string;
	meta_description: string;
	intro_content: string;
	filters: unknown;
	is_indexed: boolean;
};

export const load: PageServerLoad = async ({ params, url, locals }) => {
	const jobCategory = getJobCategoryPage(params.slug);
	if (jobCategory) {
		const page = parseSocialImagePage(url.searchParams.get('page'));
		const closing_on = toDateKey(url.searchParams.get('closing_on'));
		const result = await loadJobCategoryJobs(jobCategory, {
			page,
			pageSize: TAG_SHARE_PAGE_SIZE,
			closing_on
		});
		return {
			kind: 'share' as const,
			category: jobCategory,
			jobs: result.jobs,
			total: result.total,
			page: result.page,
			pageSize: result.pageSize,
			totalPages: result.totalPages,
			updatedAt: result.updatedAt,
			postedDay: result.postedDay,
			closingOn: closing_on
		};
	}

	const categoryRows = await query<CategoryPageRow>(
		`SELECT slug, title, h1, meta_description, intro_content, filters, is_indexed
		 FROM category_pages
		 WHERE slug = $1`,
		[params.slug]
	);
	const category = categoryRows[0];

	if (!category || !category.is_indexed) {
		error(404, 'Category not found');
	}

	const session = await locals.auth();
	const preset = (category.filters ?? {}) as Partial<JobFilters>;
	const urlFilters = parseJobFilters(url);

	const merged: JobFilters = {
		...urlFilters,
		degree_areas: preset.degree_areas?.length ? preset.degree_areas : urlFilters.degree_areas,
		education_level: preset.education_level ?? urlFilters.education_level,
		ad_date: urlFilters.ad_date,
		closing_on: urlFilters.closing_on,
		posted_by: urlFilters.posted_by,
		donor_name: urlFilters.donor_name,
		portal: urlFilters.portal,
		grade: preset.grade ?? urlFilters.grade,
		qualification: preset.qualification?.length
			? selectedQualificationLevels(preset)
			: urlFilters.qualification.length
				? urlFilters.qualification
				: selectedQualificationLevels({
						qualification_from: preset.qualification_from ?? urlFilters.qualification_from,
						qualification_to:
							preset.qualification_to ??
							preset.qualification_level ??
							urlFilters.qualification_to
					}),
		qualification_from: preset.qualification_from ?? urlFilters.qualification_from,
		qualification_to:
			preset.qualification_to ??
			preset.qualification_level ??
			urlFilters.qualification_to,
		domicile: urlFilters.domicile.length
			? urlFilters.domicile
			: selectedDomiciles(preset),
		tag: urlFilters.tag,
		place_of_posting: urlFilters.place_of_posting ?? preset.place_of_posting ?? null,
		q: urlFilters.q,
		sort: urlFilters.sort,
		page: urlFilters.page,
		pageSize: urlFilters.pageSize,
		show_expired: urlFilters.show_expired,
		age: urlFilters.age,
		age_from: urlFilters.age_from,
		age_to: urlFilters.age_to,
		include_no_max_age: urlFilters.include_no_max_age,
		age_max: urlFilters.age_max,
		department: urlFilters.department,
		collar: urlFilters.collar,
		province: urlFilters.province,
		program: urlFilters.program,
		has_salary: urlFilters.has_salary,
		permanent_only: urlFilters.permanent_only,
		personalized: urlFilters.personalized,
		exclude_female_only: false,
		personalized_degree_terms: [],
		women_only: urlFilters.women_only,
		transgender_applicable: urlFilters.transgender_applicable,
		disability_quota: urlFilters.disability_quota,
		minority_quota: urlFilters.minority_quota,
		min_salary: urlFilters.min_salary,
		salary_from: urlFilters.salary_from,
		salary_to: urlFilters.salary_to
	};

	const filters = await applyPersonalizedFilters(merged, session?.user?.id);

	const filtered = Boolean(
		urlFilters.ad_date ||
			urlFilters.closing_on ||
			urlFilters.posted_by ||
			urlFilters.donor_name ||
			urlFilters.portal ||
			urlFilters.gender ||
			urlFilters.place_of_posting ||
			urlFilters.domicile.length ||
			urlFilters.domicile_region.length ||
			urlFilters.tag.length ||
			urlFilters.department ||
			urlFilters.program ||
			urlFilters.collar.length ||
			urlFilters.has_salary ||
			urlFilters.permanent_only ||
			urlFilters.personalized ||
			urlFilters.women_only ||
			urlFilters.transgender_applicable ||
			urlFilters.disability_quota ||
			urlFilters.minority_quota ||
			urlFilters.min_salary != null ||
			urlFilters.salary_from != null ||
			urlFilters.salary_to != null ||
			urlFilters.keyword ||
			urlFilters.q ||
			isAgeFilterActive(urlFilters) ||
			urlFilters.grade ||
			urlFilters.show_expired
	);

	const filtersSnapshot = jobFiltersSnapshot({
		...merged,
		personalized: Boolean(filters.personalized),
		sort: filters.sort
	});
	const tracking = {
		...jobQueryTrackingFromLocals(locals, repairedPathnameSearch(url)),
		log: filtered
	};

	const listing = await listJobs(filters, tracking)
		.then((result) => ({
			jobs: result.jobs,
			total: result.total,
			totalPages: result.totalPages,
			fuzzyFallbackUsed: Boolean(result.fuzzyFallbackUsed),
			relaxedTotal: result.relaxedTotal ?? null,
			error: null as string | null
		}))
		.catch((err) => {
			console.error('Failed to load category jobs', err);
			return {
				jobs: [],
				total: 0,
				totalPages: 1,
				fuzzyFallbackUsed: false,
				relaxedTotal: null as number | null,
				error: 'We could not load job listings right now. Please try again shortly.' as string | null
			};
		});

	return {
		kind: 'category' as const,
		category: {
			slug: category.slug,
			title: category.title,
			h1: category.h1,
			meta_description: category.meta_description,
			intro_content: category.intro_content
		},
		filters: filtersSnapshot,
		personalizedSummary: filters.personalized_context?.summary ?? null,
		filtered,
		resultCount: listing.total,
		listing,
		closingOnDates: getClosingOnDates().catch((err) => {
			console.error('Failed to load closing-on dates', err);
			return [] as string[];
		}),
		postedOnDates: getPostedOnDates().catch((err) => {
			console.error('Failed to load posted-on dates', err);
			return [] as string[];
		})
	};
};
