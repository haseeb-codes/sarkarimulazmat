<script lang="ts">
	import { browser } from '$app/environment';
	import { goto, invalidateAll } from '$app/navigation';
	import { navigating, page } from '$app/state';
	import { onDestroy } from 'svelte';
	import { ensureAdThumb, getAdThumbStatus, subscribeAdThumbs } from '$lib/ad-thumb';
	import { adDetailHref } from '$lib/ads-utils';
	import { debounce, SEARCH_DEBOUNCE_MS } from '$lib/debounce';
	import { formatDateLabel, getJobAdKind, getJobAdThumbUrl } from '$lib/jobs-utils';
	import JobAdModal from '$lib/components/jobs/job-ad-modal.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import LoaderCircleIcon from '@lucide/svelte/icons/loader-circle';
	import SearchIcon from '@lucide/svelte/icons/search';
	import XIcon from '@lucide/svelte/icons/x';
	import type { ListAd } from '$lib/server/ad-list-dto';

	let { data } = $props();

	let draft = $state('');
	let focused = $state(false);
	let lastUrlQ: string | null = null;

	const urlQ = $derived(page.url.searchParams.get('q')?.trim() ?? '');
	const isSearching = $derived(navigating.to?.url.pathname === '/ads');

	$effect(() => {
		const current = urlQ;
		if (current !== lastUrlQ) {
			lastUrlQ = current;
			if (!focused || draft.trim() === current) {
				draft = current;
			}
		}
	});

	function buildSearchHref(q: string): string {
		const params = new URLSearchParams();
		if (q) params.set('q', q);
		const qs = params.toString();
		return qs ? `/ads?${qs}` : '/ads';
	}

	async function navigate(q: string, options: { keepFocus: boolean; replaceState: boolean }) {
		const committed = q.trim();
		if (committed === urlQ) {
			if (data.error) await invalidateAll();
			return;
		}
		await goto(buildSearchHref(committed), {
			keepFocus: options.keepFocus,
			noScroll: true,
			replaceState: options.replaceState
		});
	}

	const scheduleCommit = debounce(
		() => {
			void navigate(draft, { keepFocus: true, replaceState: true });
		},
		SEARCH_DEBOUNCE_MS
	);

	onDestroy(() => scheduleCommit.cancel());

	function commitNow(event?: Event) {
		event?.preventDefault();
		scheduleCommit.cancel();
		void navigate(draft, { keepFocus: false, replaceState: false });
	}

	function clearSearch() {
		scheduleCommit.cancel();
		draft = '';
		if (urlQ) {
			void goto('/ads', { noScroll: true });
		}
	}

	const isFiltered = $derived(Boolean(urlQ) || data.page > 1);

	const title = $derived(
		urlQ
			? `Job ads matching “${urlQ}” — Sarkari Mulazmat`
			: 'Job Advertisements — Sarkari Mulazmat'
	);

	const description = $derived(
		urlQ
			? `Search results for “${urlQ}” in government job newspaper advertisements on Sarkari Mulazmat.`
			: 'Browse government job newspaper advertisements in Pakistan — ad codes, headlines, and vacancy counts.'
	);

	const canonical = $derived(new URL('/ads', page.url.origin).href);

	const jsonLd = $derived({
		'@context': 'https://schema.org',
		'@type': 'CollectionPage',
		name: 'Job Advertisements',
		description,
		url: canonical,
		mainEntity: {
			'@type': 'ItemList',
			numberOfItems: data.total,
			itemListElement: data.ads.map((ad, index) => ({
				'@type': 'ListItem',
				position: (data.page - 1) * data.pageSize + index + 1,
				url: new URL(adDetailHref(ad.ad_slug), page.url.origin).href,
				name: ad.ad_headline ?? ad.ad_slug
			}))
		}
	});

	const breadcrumbLd = $derived({
		'@context': 'https://schema.org',
		'@type': 'BreadcrumbList',
		itemListElement: [
			{
				'@type': 'ListItem',
				position: 1,
				name: 'Home',
				item: new URL('/', page.url.origin).href
			},
			{
				'@type': 'ListItem',
				position: 2,
				name: 'Job advertisements',
				item: canonical
			}
		]
	});

	const cardClass =
		'group flex h-full min-h-11 items-start gap-3 rounded-xl border border-border bg-card p-4 shadow-xs transition-colors hover:border-primary/40 hover:bg-primary/5';

	let adThumbTick = $state(0);
	let modalOpen = $state(false);
	let modalAd = $state<ListAd | null>(null);

	function candidateThumbUrl(ad: ListAd): string | null {
		return getJobAdKind(ad.cloudflare_file_path) === 'image'
			? getJobAdThumbUrl(ad.cloudflare_file_path)
			: null;
	}

	function thumbState(ad: ListAd): { showSlot: boolean; url: string | null } {
		void adThumbTick;
		const candidate = candidateThumbUrl(ad);
		if (!candidate) return { showSlot: false, url: null };
		const status = getAdThumbStatus(candidate) ?? 'pending';
		if (status === 'missing') return { showSlot: false, url: null };
		return { showSlot: true, url: status === 'ok' ? candidate : null };
	}

	function openAdModal(ad: ListAd) {
		modalAd = ad;
		modalOpen = true;
	}

	$effect(() => {
		if (!browser) return;
		let hasAny = false;
		for (const ad of data.ads) {
			const thumb = candidateThumbUrl(ad);
			if (thumb) {
				ensureAdThumb(thumb);
				hasAny = true;
			}
		}
		if (!hasAny) return;
		return subscribeAdThumbs(() => {
			adThumbTick += 1;
		});
	});

	function pageHref(nextPage: number) {
		const params = new URLSearchParams();
		if (urlQ) params.set('q', urlQ);
		if (nextPage > 1) params.set('page', String(nextPage));
		const qs = params.toString();
		return qs ? `/ads?${qs}` : '/ads';
	}

	function vacancyLabel(count: number | null) {
		if (count == null) return '—';
		return `${count.toLocaleString('en-PK')} ${count === 1 ? 'vacancy' : 'vacancies'}`;
	}
</script>

{#snippet adThumb(ad: ListAd, sizeClass = 'h-20 w-16 lg:h-24 lg:w-20')}
	{@const thumb = thumbState(ad)}
	{#if thumb.showSlot}
		<button
			type="button"
			onclick={() => openAdModal(ad)}
			class="group/thumb relative shrink-0 overflow-hidden rounded-md bg-muted ring-1 ring-border outline-none focus-visible:ring-2 focus-visible:ring-ring {sizeClass}"
			aria-label="View advertisement for {ad.ad_headline ?? ad.ad_slug}"
			aria-busy={!thumb.url}
		>
			{#if thumb.url}
				<img
					src={thumb.url}
					alt=""
					decoding="async"
					class="absolute inset-0 size-full object-cover object-top transition-transform duration-200 group-hover/thumb:scale-105"
				/>
				<span
					class="absolute inset-x-0 bottom-0 bg-foreground/75 py-0.5 text-center text-[10px] font-medium text-background opacity-0 transition-opacity group-hover/thumb:opacity-100"
				>
					View ad
				</span>
			{:else}
				<span class="sr-only">Loading advertisement thumbnail</span>
				<span
					aria-hidden="true"
					class="absolute inset-0 animate-pulse bg-muted-foreground/10"
				></span>
			{/if}
		</button>
	{/if}
{/snippet}

{#snippet adPostedBy(ad: ListAd)}
	{#if ad.posted_by}
		<p class="mt-1 text-xs text-muted-foreground">{ad.posted_by}</p>
	{/if}
{/snippet}

{#snippet postedOnLabel(ad: ListAd)}
	{#if ad.file_creation_date}
		{formatDateLabel(ad.file_creation_date)}
	{:else}
		—
	{/if}
{/snippet}

{#snippet lastDateLabel(ad: ListAd)}
	{#if ad.last_date_to_apply}
		{formatDateLabel(ad.last_date_to_apply)}
	{:else}
		—
	{/if}
{/snippet}

<svelte:head>
	<title>{title}</title>
	<meta name="description" content={description} />
	<link rel="canonical" href={canonical} />
	{#if isFiltered}
		<meta name="robots" content="noindex, follow" />
	{/if}
	<meta property="og:title" content={title} />
	<meta property="og:description" content={description} />
	<meta property="og:type" content="website" />
	<meta property="og:url" content={canonical} />
	<meta name="twitter:card" content="summary" />
	{#if !data.error && data.ads.length > 0}
		{@html `<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>`}
	{/if}
	{@html `<script type="application/ld+json">${JSON.stringify(breadcrumbLd)}</script>`}
</svelte:head>

{#if modalAd}
	<JobAdModal
		bind:open={modalOpen}
		title={modalAd.ad_headline ?? modalAd.ad_slug}
		cloudflareFilePath={modalAd.cloudflare_file_path}
	/>
{/if}

<div class="space-y-4 sm:space-y-6">
	<div class="space-y-4">
		<div class="space-y-2">
			<a href="/" class="text-sm text-muted-foreground hover:text-foreground">← All jobs</a>
			<h1>Job advertisements</h1>
			<p class="max-w-2xl text-sm text-muted-foreground sm:text-base">
				Browse newspaper job ads published on Sarkari Mulazmat. Open an ad to see every posting extracted
				from that notice.
			</p>
		</div>

		<form
			method="get"
			action="/ads"
			class="relative max-w-2xl"
			role="search"
			aria-label="Search advertisements"
			onsubmit={commitNow}
		>
			{#if isSearching}
				<LoaderCircleIcon
					class="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 animate-spin text-primary"
					aria-hidden="true"
				/>
			{:else}
				<SearchIcon
					class="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-primary"
					aria-hidden="true"
				/>
			{/if}
			<Input
				id="ads-search"
				type="search"
				name="q"
				bind:value={draft}
				oninput={scheduleCommit}
				onfocus={() => (focused = true)}
				onblur={() => (focused = false)}
				placeholder="Search by headline, department, ad code, or description…"
				class="h-12 w-full rounded-xl border-border bg-card pl-11 text-base shadow-sm md:text-base [&::-webkit-search-cancel-button]:hidden {draft || urlQ
					? 'pr-36'
					: 'pr-24'}"
				autocomplete="off"
				enterkeyhint="search"
				aria-controls="ads-results"
			/>
			<div class="absolute top-1/2 right-2 flex -translate-y-1/2 items-center gap-1">
				{#if draft || urlQ}
					<button
						type="button"
						onclick={clearSearch}
						class="inline-flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
						aria-label="Clear search and show all advertisements"
					>
						<XIcon class="size-4" aria-hidden="true" />
					</button>
				{/if}
				<Button
					type="submit"
					class="h-9 px-3"
					aria-label="Search advertisements"
					aria-busy={isSearching}
				>
					Search
				</Button>
			</div>
		</form>

		{#if urlQ}
			<p class="text-sm text-muted-foreground">
				Showing results for “{urlQ}”.
				<a href="/ads" class="font-medium text-primary underline-offset-2 hover:underline">
					View all advertisements
				</a>
			</p>
		{/if}
	</div>

	{#if data.error}
		<div
			class="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
			role="alert"
		>
			{data.error}
		</div>
	{:else if data.ads.length === 0}
		<div
			id="ads-results"
			class="rounded-lg border border-dashed border-border px-4 py-10 text-center sm:px-6 sm:py-12"
		>
			{#if urlQ}
				<p class="font-medium">No advertisements match “{urlQ}”</p>
				<p class="mt-1 text-sm text-muted-foreground">
					Try a shorter phrase, ad code, or department name from the headline.
				</p>
				<Button href="/ads" variant="outline" size="sm" class="mt-4">Clear search</Button>
			{:else}
				<p class="font-medium">No advertisements found</p>
				<p class="mt-1 text-sm text-muted-foreground">Check back later for new job ads.</p>
			{/if}
		</div>
	{:else}
		<p id="ads-results" class="text-sm text-muted-foreground">
			{#if urlQ}
				{data.total.toLocaleString('en-PK')} result{data.total === 1 ? '' : 's'} for “{urlQ}”
				<span class="mx-1">·</span>
				<a href="/ads" class="font-medium text-primary underline-offset-2 hover:underline">
					View all
				</a>
			{:else}
				{data.total.toLocaleString('en-PK')} advertisement{data.total === 1 ? '' : 's'}
			{/if}
			{#if data.totalPages > 1}
				· page {data.page} of {data.totalPages}
			{/if}
		</p>

		<!-- Mobile / tablet: card list -->
		<ul class="grid gap-3 md:hidden" aria-label="Job advertisements">
			{#each data.ads as ad (ad.ad_slug)}
				<li>
					<div class={cardClass}>
						{@render adThumb(ad, 'h-20 w-16')}
						<a href={adDetailHref(ad.ad_slug)} class="flex min-w-0 flex-1 flex-col gap-2">
							<span class="font-semibold text-foreground">{ad.ad_headline ?? ad.ad_slug}</span>
							<div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
								<span class="tabular-nums">
									<span class="font-medium text-foreground/80">Posted on:</span>
									{@render postedOnLabel(ad)}
								</span>
								<span class="tabular-nums">
									<span class="font-medium text-foreground/80">Last date:</span>
									{@render lastDateLabel(ad)}
								</span>
								<span class="tabular-nums font-medium text-primary underline-offset-2 group-hover:underline">
									{vacancyLabel(ad.vacancies)}
								</span>
								{#if ad.ad_code}
									<span class="break-all">{ad.ad_code}</span>
								{/if}
							</div>
							{@render adPostedBy(ad)}
						</a>
					</div>
				</li>
			{/each}
		</ul>

		<!-- Desktop: table -->
		<div class="hidden overflow-x-auto rounded-xl border border-border md:block">
			<table class="w-full text-left text-sm">
				<thead class="border-b border-border bg-muted/40">
					<tr>
						<th class="px-4 py-3 font-semibold whitespace-nowrap lg:px-5" scope="col">Posted On</th>
						<th class="px-4 py-3 font-semibold lg:px-5" scope="col">Headline</th>
						<th class="px-4 py-3 font-semibold whitespace-nowrap lg:px-5" scope="col">Last date</th>
						<th class="px-4 py-3 text-right font-semibold lg:px-5" scope="col">Vacancies</th>
						<th class="px-4 py-3 font-semibold lg:px-5" scope="col">Ad code</th>
					</tr>
				</thead>
				<tbody>
					{#each data.ads as ad (ad.ad_slug)}
						<tr class="border-b border-border last:border-b-0 hover:bg-muted/30">
							<td class="px-4 py-3 align-top whitespace-nowrap tabular-nums text-muted-foreground lg:px-5">
								{@render postedOnLabel(ad)}
							</td>
							<td class="min-w-0 px-4 py-3 align-top lg:px-5">
								<div class="flex items-start gap-3">
									{@render adThumb(ad, 'h-20 w-16 lg:h-24 lg:w-20')}
									<div class="min-w-0 flex-1">
										<a
											href={adDetailHref(ad.ad_slug)}
											class="font-medium text-foreground hover:text-primary hover:underline"
										>
											{ad.ad_headline ?? ad.ad_slug}
										</a>
										{@render adPostedBy(ad)}
									</div>
								</div>
							</td>
							<td class="px-4 py-3 align-top whitespace-nowrap tabular-nums text-muted-foreground lg:px-5">
								{@render lastDateLabel(ad)}
							</td>
							<td class="px-4 py-3 align-top text-right tabular-nums lg:px-5">
								<a
									href={adDetailHref(ad.ad_slug)}
									class="font-medium text-foreground hover:text-primary hover:underline"
									aria-label="View {vacancyLabel(ad.vacancies)} for {ad.ad_headline ?? ad.ad_slug}"
								>
									{ad.vacancies ?? '—'}
								</a>
							</td>
							<td class="max-w-[12rem] px-4 py-3 align-top break-words text-muted-foreground lg:max-w-none lg:px-5 lg:whitespace-nowrap">
								{ad.ad_code ?? '—'}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>

		<nav class="flex flex-wrap items-center justify-center gap-2 sm:gap-3" aria-label="Advertisement pages">
			{#if data.totalPages > 1}
				{#if data.page > 1}
					<a
						href={pageHref(data.page - 1)}
						class="inline-flex h-8 min-w-24 items-center justify-center rounded-md border border-border bg-background px-3 text-sm font-medium shadow-xs hover:bg-muted"
					>
						Previous
					</a>
				{/if}
				<span class="w-full text-center text-sm text-muted-foreground sm:w-auto">
					Page {data.page} of {data.totalPages}
				</span>
				{#if data.page < data.totalPages}
					<a
						href={pageHref(data.page + 1)}
						class="inline-flex h-8 min-w-24 items-center justify-center rounded-md border border-border bg-background px-3 text-sm font-medium shadow-xs hover:bg-muted"
					>
						Next
					</a>
				{/if}
			{/if}
		</nav>
	{/if}
</div>
