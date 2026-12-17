import type { PageServerLoad } from './$types';
import {
	filtersAreActive,
	getClosingOnDates,
	getPostedOnDates,
	listJobs,
	parseJobFilters
} from '$lib/server/jobs';
import { getTopTagCounts } from '$lib/server/job-category-jobs';
import { jobFiltersSnapshot } from '$lib/server/filters-snapshot';
import { applyPersonalizedFilters } from '$lib/server/personalized-jobs';
import { jobQueryTrackingFromLocals } from '$lib/server/request-context';
import { repairedPathnameSearch } from '$lib/jobs-utils';

export const load: PageServerLoad = async ({ url, locals }) => {
	const session = await locals.auth();
	const urlFilters = parseJobFilters(url);
	const filters = await applyPersonalizedFilters(urlFilters, session?.user?.id);
	const snapshot = jobFiltersSnapshot({
		...urlFilters,
		personalized: Boolean(filters.personalized),
		sort: filters.sort
	});
	const filtered = filtersAreActive(filters);
	const tracking = jobQueryTrackingFromLocals(locals, repairedPathnameSearch(url));

	// Await listings so jobs are in the HTML. Streamed promises on Cloudflare
	// continue after hooks finish and used to miss the Hyperdrive connection.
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
			console.error('Failed to load jobs', err);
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
		filters: snapshot,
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
		}),
		topTags: getTopTagCounts().catch((err) => {
			console.error('Failed to load top tags', err);
			return [] as Awaited<ReturnType<typeof getTopTagCounts>>;
		})
	};
};
