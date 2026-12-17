<script lang="ts">
	import FiltersDrawer from '$lib/components/jobs/filters-drawer.svelte';
	import JobList from '$lib/components/jobs/job-list.svelte';
	import PersonalizedSummaryBanner from '$lib/components/jobs/personalized-summary-banner.svelte';
	import { filtersToSearchParams, type FilterParams } from '$lib/jobs-utils';
	import type { PersonalizedSummary } from '$lib/profile-options';

	type ListingResult = {
		jobs: any[];
		total: number;
		totalPages: number;
		fuzzyFallbackUsed?: boolean;
		relaxedTotal?: number | null;
		error: string | null;
	};

	const EMPTY_LISTING: ListingResult = {
		jobs: [],
		total: 0,
		totalPages: 1,
		fuzzyFallbackUsed: false,
		relaxedTotal: null,
		error: null
	};

	function isPromise<T>(value: T | Promise<T>): value is Promise<T> {
		return (
			typeof value === 'object' &&
			value !== null &&
			'then' in value &&
			typeof (value as Promise<T>).then === 'function'
		);
	}

	let {
		filters,
		personalizedSummary = null,
		listing: listingInput,
		resultCount: resultCountInput,
		closingOnDates = null,
		postedOnDates = null,
		loading = false
	}: {
		filters: FilterParams;
		personalizedSummary?: PersonalizedSummary | null;
		listing: ListingResult | Promise<ListingResult>;
		resultCount?: number | Promise<number>;
		/** Unique last-date-to-apply values for the Closing On filter (streamed). */
		closingOnDates?: Promise<string[]> | string[] | null;
		/** Unique ad_date values for the Posted On filter (streamed). */
		postedOnDates?: Promise<string[]> | string[] | null;
		loading?: boolean;
	} = $props();

	/** Identity of the active filter set — mirrors URL search params, ignores page. */
	const filterKey = $derived(
		filtersToSearchParams({ ...filters, page: 1 }).toString()
	);

	/**
	 * Resolved payloads carry the filter set they were requested for. Anything tagged with a
	 * stale key is treated as still-loading, so results from the previous filters are never
	 * rendered against the current ones.
	 */
	let resolvedListing = $state<{ key: string; value: ListingResult } | null>(null);
	let resolvedCount = $state<{ key: string; value: number } | null>(null);

	$effect(() => {
		const input = listingInput;
		const key = filterKey;

		if (!isPromise(input)) return;

		let cancelled = false;

		void input
			.then((value) => {
				if (!cancelled) resolvedListing = { key, value };
			})
			.catch(() => {
				if (!cancelled) {
					resolvedListing = {
						key,
						value: {
							jobs: [],
							total: 0,
							totalPages: 1,
							error: 'We could not load job listings right now. Please try again shortly.'
						}
					};
				}
			});

		return () => {
			cancelled = true;
		};
	});

	$effect(() => {
		const input = resultCountInput;
		const key = filterKey;

		if (input === undefined || !isPromise(input)) return;

		let cancelled = false;

		void input
			.then((value) => {
				if (!cancelled) resolvedCount = { key, value };
			})
			.catch(() => {
				if (!cancelled) resolvedCount = { key, value: 0 };
			});

		return () => {
			cancelled = true;
		};
	});

	const listing = $derived.by(() => {
		if (!isPromise(listingInput)) return listingInput;
		const resolved = resolvedListing;
		return resolved && resolved.key === filterKey ? resolved.value : null;
	});

	const resultCount = $derived.by(() => {
		if (resultCountInput === undefined) return listing?.total ?? null;
		if (!isPromise(resultCountInput)) return resultCountInput;
		const resolved = resolvedCount;
		return resolved && resolved.key === filterKey ? resolved.value : null;
	});

	const showListingLoading = $derived(loading || listing === null);
	const showCountLoading = $derived(loading || resultCount === null);
	const pageSize = $derived(filters.pageSize ?? 20);
	const totalPages = $derived.by(() => {
		if (listing?.totalPages != null) return listing.totalPages;
		if (resultCount != null) return Math.max(1, Math.ceil(resultCount / pageSize));
		return 1;
	});
</script>

<!--
  Keep FiltersDrawer mounted across listing updates so mobile drawer open state,
  sticky search, and window scroll aren't reset when listing refetches.
-->
<FiltersDrawer
	{filters}
	resultCount={resultCount}
	countLoading={showCountLoading}
	listingLoading={showListingLoading}
	listingError={listing?.error ?? null}
	{totalPages}
	{closingOnDates}
	{postedOnDates}
>
	{#if filters.personalized && personalizedSummary}
		<PersonalizedSummaryBanner summary={personalizedSummary} />
	{/if}
	<JobList
		jobs={(listing ?? EMPTY_LISTING).jobs}
		total={resultCount ?? listing?.total ?? 0}
		totalPages={totalPages}
		filters={filters as any}
		fuzzyFallbackUsed={Boolean(listing?.fuzzyFallbackUsed)}
		relaxedTotal={listing?.relaxedTotal ?? null}
		error={listing?.error ?? null}
		loading={showListingLoading}
	/>
</FiltersDrawer>
