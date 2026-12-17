<script lang="ts">
	import { browser } from '$app/environment';
	import { goto } from '$app/navigation';
	import { navigating, page } from '$app/state';
	import DomicilePromptDialog from '$lib/components/jobs/domicile-prompt-dialog.svelte';
	import HomePageHero from '$lib/components/jobs/home-page-hero.svelte';
	import JobsBrowseShell from '$lib/components/jobs/jobs-browse-shell.svelte';
	import TagChipsAsync from '$lib/components/jobs/tag-chips-async.svelte';
	import {
		selectedDomicileRegions,
		type DomicileRegionKey
	} from '$lib/domicile-regions';
	import { filtersToHref, selectedDomiciles } from '$lib/jobs-utils';
	import {
		getUserDomicile,
		setUserDomicile,
		USER_DOMICILE_NONE,
		type StoredUserDomicile
	} from '$lib/user-domicile';
	import { normalizeProfileDomicile } from '$lib/profile-options';

	let { data } = $props();

	let domicilePromptOpen = $state(false);
	let domicilePreferenceApplied = $state(false);

	const isNavigating = $derived(
		navigating.to !== null &&
			(navigating.to.route.id === '/' || navigating.to.route.id === '/[slug]')
	);

	const title = $derived(
		data.filtered
			? `Filtered Government Jobs — Sarkari Mulazmat`
			: `Latest Government Jobs in Pakistan | Sarkari Mulazmat`
	);

	const canonical = $derived(new URL('/', page.url.origin).href);

	const urlHasDomicile = $derived(
		selectedDomicileRegions(data.filters).some((key) => key !== 'any') ||
			selectedDomiciles(data.filters).length > 0
	);

	function applyDomicileFilter(region: Exclude<DomicileRegionKey, 'any'>) {
		goto(
			filtersToHref(
				{ ...data.filters, domicile_region: [region], domicile: [], page: 1 },
				page.url.pathname
			),
			{ replaceState: true, keepFocus: true, noScroll: true }
		);
	}

	function handleDomicileSelect(region: Exclude<DomicileRegionKey, 'any'>) {
		setUserDomicile(region);
		domicilePromptOpen = false;
		domicilePreferenceApplied = true;
		applyDomicileFilter(region);
	}

	function handleDomicileSkip() {
		setUserDomicile(USER_DOMICILE_NONE);
		domicilePromptOpen = false;
		domicilePreferenceApplied = true;
	}

	$effect(() => {
		if (!browser || domicilePreferenceApplied) return;

		const profileDomicile = normalizeProfileDomicile(page.data.profile?.domicile_region);
		const stored = getUserDomicile();
		const regions = selectedDomicileRegions(data.filters).filter((key) => key !== 'any');

		if (urlHasDomicile) {
			if (stored == null && regions[0]) {
				setUserDomicile(regions[0] as StoredUserDomicile);
			}
			domicilePreferenceApplied = true;
			return;
		}

		// Signed-in users with a saved profile domicile already get server-side domicile matching in Personalized mode.
		if (profileDomicile) {
			if (stored == null) setUserDomicile(profileDomicile);
			domicilePreferenceApplied = true;
			if (!data.filters.personalized) {
				queueMicrotask(() => applyDomicileFilter(profileDomicile));
			}
			return;
		}

		if (stored == null) {
			domicilePromptOpen = true;
			return;
		}

		domicilePreferenceApplied = true;
		if (stored !== USER_DOMICILE_NONE && stored !== 'any') {
			const region = stored;
			queueMicrotask(() => applyDomicileFilter(region));
		}
	});
</script>

<svelte:head>
	<title>{title}</title>
	<meta
		name="description"
		content={data.filtered
			? `Browse government job postings matching your filters on Sarkari Mulazmat.`
			: `Find the latest government jobs in Pakistan from FPSC, PPSC, NTS, NJP, ETEA and other official sources. Filter vacancies by education, age, domicile and deadline.`}
	/>
	<link rel="canonical" href={canonical} />
	{#if data.filtered}
		<meta name="robots" content="noindex, follow" />
	{/if}
	<meta property="og:title" content={title} />
	<meta
		property="og:description"
		content={data.filtered
			? `Browse government job postings matching your filters on Sarkari Mulazmat.`
			: `Find the latest government jobs in Pakistan from FPSC, PPSC, NTS, NJP, ETEA and other official sources. Filter vacancies by education, age, domicile and deadline.`}
	/>
	<meta property="og:type" content="website" />
	<meta property="og:url" content={page.url.href} />
	<meta name="twitter:card" content="summary" />
</svelte:head>

<div class="space-y-2 sm:space-y-4">
	{#if data.filtered}
		<div class="flex flex-wrap items-baseline gap-x-3 gap-y-1 md:hidden">
			<h1 class="shrink-0">Government jobs in Pakistan</h1>
			<p class="min-w-0 text-sm text-muted-foreground lg:text-base">
				Browse postings matching your current filters.
			</p>
		</div>
	{/if}

	<div class="space-y-1 sm:space-y-2 {data.filtered ? 'hidden md:block' : ''}">
		{#if data.filtered}
			<h1 class="sr-only">Government jobs in Pakistan</h1>
		{/if}
		<HomePageHero showIntro={!data.filtered} />
		<TagChipsAsync tags={data.topTags} />
	</div>

	<JobsBrowseShell
		filters={data.filters}
		personalizedSummary={data.personalizedSummary}
		listing={data.listing}
		resultCount={data.resultCount}
		closingOnDates={data.closingOnDates}
		postedOnDates={data.postedOnDates}
		loading={isNavigating}
	/>
</div>

<DomicilePromptDialog
	bind:open={domicilePromptOpen}
	onSelect={handleDomicileSelect}
	onSkip={handleDomicileSkip}
/>
