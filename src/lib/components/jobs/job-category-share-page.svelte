<script lang="ts">
	import { page as appPage } from '$app/state';
	import logo from '$lib/assets/logo.png';
	import JobCard from '$lib/components/job-card.svelte';
	import ForceLightMode from '$lib/components/jobs/force-light-mode.svelte';
	import {
		SITE_HREF,
		SITE_NAME,
		SITE_URL,
		CLOSING_SOON_JOBS_SLUG,
		LATEST_POSTED_JOBS_SLUG,
		type JobCategoryPageDef
	} from '$lib/job-category-pages';
	import { formatDateLabel, homeHrefFromUrl } from '$lib/jobs-utils';

	type ShareJob = {
		row_id: number;
		slug: string;
		title: string | null;
		department: string | null;
		education_level: string | null;
		project_program_name: string | null;
		ad_date?: string | Date | null;
		degree_area: string | null;
		degrees: string | null;
		grade: string | null;
		place_of_posting: string | null;
		domicile: string | null;
		gender: string | null;
		disability_quota?: boolean | null;
		collar?: string | null;
		donor_name?: string | null;
		salary?: number | null;
		min_age: number | null;
		max_age: number | null;
		last_date_to_apply: string | Date | null;
		cloudflare_file_path?: string | null;
		application_online_address?: string | null;
		email?: string | null;
		url_web_title?: string | null;
	};

	let {
		category,
		jobs,
		total,
		page,
		totalPages,
		updatedAt,
		postedDay = null,
		closingOn = null
	}: {
		category: JobCategoryPageDef;
		jobs: ShareJob[];
		total: number;
		page: number;
		totalPages: number;
		updatedAt: string;
		postedDay?: string | null;
		closingOn?: string | null;
	} = $props();

	const updatedLabel = $derived(
		new Date(updatedAt).toLocaleDateString('en-PK', {
			day: 'numeric',
			month: 'short',
			year: 'numeric'
		})
	);

	const showPagination = $derived(totalPages > 1);
	const homeHref = $derived(homeHrefFromUrl(appPage.url));
	const pageHref = (targetPage: number) => {
		const params = new URLSearchParams(appPage.url.searchParams);
		if (targetPage <= 1) params.delete('page');
		else params.set('page', String(targetPage));
		const qs = params.toString();
		return qs ? `/${category.slug}?${qs}` : `/${category.slug}`;
	};

	/** Compact page list: first/last + a small window around the current page. */
	const PAGE_WINDOW = 2;
	type PageItem = number | 'ellipsis';
	const pageItems = $derived.by((): PageItem[] => {
		if (totalPages <= 7) {
			return Array.from({ length: totalPages }, (_, index) => index + 1);
		}

		const pages = new Set<number>();
		pages.add(1);
		pages.add(totalPages);
		for (let p = page - PAGE_WINDOW; p <= page + PAGE_WINDOW; p++) {
			if (p >= 1 && p <= totalPages) pages.add(p);
		}

		const sorted = [...pages].sort((a, b) => a - b);
		const items: PageItem[] = [];
		for (let i = 0; i < sorted.length; i++) {
			const current = sorted[i]!;
			const prev = sorted[i - 1];
			if (prev != null && current - prev > 1) items.push('ellipsis');
			items.push(current);
		}
		return items;
	});

	const canonical = $derived(`${SITE_HREF}${pageHref(page)}`);
	const prevHref = $derived(page > 1 ? `${SITE_HREF}${pageHref(page - 1)}` : null);
	const nextHref = $derived(page < totalPages ? `${SITE_HREF}${pageHref(page + 1)}` : null);

	const postedDayLabel = $derived(
		postedDay ? formatDateLabel(postedDay) : null
	);
	const closingOnLabel = $derived(closingOn ? formatDateLabel(closingOn) : null);
	const isLatestPostedTag = $derived(category.slug === LATEST_POSTED_JOBS_SLUG);
	const isClosingSoonTag = $derived(category.slug === CLOSING_SOON_JOBS_SLUG);

	const shareGridClass = $derived.by(() => {
		const columnCount = Math.min(jobs.length, 2);
		return columnCount === 1 ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-2';
	});
</script>

<svelte:head>
	<title>{category.title}</title>
	<meta name="description" content={category.metaDescription} />
	<link rel="canonical" href={canonical} />
	{#if prevHref}
		<link rel="prev" href={prevHref} />
	{/if}
	{#if nextHref}
		<link rel="next" href={nextHref} />
	{/if}
	<meta property="og:title" content={category.title} />
	<meta property="og:description" content={category.metaDescription} />
	<meta property="og:type" content="website" />
	<meta property="og:url" content={canonical} />
</svelte:head>

<ForceLightMode>
	<div class="mx-auto w-full max-w-7xl space-y-6 px-4 py-6 md:py-8">
		<header
			class="overflow-hidden rounded-xl border border-primary/25 bg-linear-to-br from-primary/15 via-primary/5 to-background shadow-sm"
		>
			<div
				class="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 px-3 py-3 text-center sm:gap-x-3 sm:px-4 sm:py-3.5"
			>
				<a
					href={homeHref}
					class="inline-flex items-center gap-2 rounded-full border border-primary/30 bg-background/80 px-3 py-1.5 shadow-xs backdrop-blur-sm transition-colors hover:border-primary/50 hover:bg-primary/5"
				>
					<img src={logo} alt="" class="h-7 w-7 shrink-0" width="28" height="28" />
					<span class="text-sm font-bold tracking-tight text-primary">{SITE_NAME}</span>
					<span class="text-primary/40" aria-hidden="true">·</span>
					<span class="text-xs font-semibold text-primary/80">
						{SITE_URL}<span class="text-primary/70">/{category.slug}</span>
					</span>
				</a>

				<span class="hidden text-primary/25 sm:inline" aria-hidden="true">|</span>

				<h1 class="text-lg font-bold tracking-tight sm:text-xl">{category.h1}</h1>

				<span class="text-muted-foreground/60" aria-hidden="true">·</span>

				<p class="text-xs text-muted-foreground sm:text-sm">
					{#if isLatestPostedTag && postedDayLabel}
						Posted {postedDayLabel}
					{:else if isClosingSoonTag && closingOnLabel}
						Closing {closingOnLabel}
					{:else}
						Updated {updatedLabel}
					{/if}
				</p>
			</div>
		</header>

		{#if jobs.length === 0}
			<div class="rounded-lg border border-dashed border-border px-6 py-12 text-center">
				<p class="font-medium">{category.emptyMessage}</p>
				<p class="mt-1 text-sm text-muted-foreground">
					Check back soon on {SITE_URL} for new listings.
				</p>
			</div>
		{:else}
			<div class="space-y-4">
				{#snippet paginationNav(label: string)}
					<nav
						aria-label={label}
						class="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/30 px-3 py-3"
					>
						<div class="mr-auto flex shrink-0 flex-wrap items-center gap-x-2 gap-y-0.5 px-1 text-sm">
							<span class="font-semibold">Page: {page}/{totalPages}</span>
							<span class="text-muted-foreground/60" aria-hidden="true">·</span>
							<span class="text-muted-foreground">
								{total.toLocaleString('en-PK')} active opening{total === 1 ? '' : 's'}
							</span>
						</div>

						{#if showPagination}
							{#if page > 1}
								<a
									href={pageHref(page - 1)}
									class="rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium transition-colors hover:border-primary/40 hover:bg-primary/5"
								>
									← Previous
								</a>
							{/if}

							{#each pageItems as item, index (typeof item === 'number' ? item : `e-${index}`)}
								{#if item === 'ellipsis'}
									<span
										class="min-w-9 px-1 py-1.5 text-center text-sm text-muted-foreground"
										aria-hidden="true"
									>
										…
									</span>
								{:else}
									<a
										href={pageHref(item)}
										aria-current={item === page ? 'page' : undefined}
										class="min-w-9 rounded-md border px-3 py-1.5 text-center text-sm font-medium transition-colors {item ===
										page
											? 'border-primary bg-primary text-primary-foreground'
											: 'border-border bg-background hover:border-primary/40 hover:bg-primary/5'}"
									>
										{item}
									</a>
								{/if}
							{/each}

							{#if page < totalPages}
								<a
									href={pageHref(page + 1)}
									class="rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium transition-colors hover:border-primary/40 hover:bg-primary/5"
								>
									Next →
								</a>
							{/if}
						{/if}
					</nav>
				{/snippet}

				{@render paginationNav('Job list pages')}

				<ul class="grid auto-rows-auto gap-3 {shareGridClass}">
					{#each jobs as job (job.slug)}
						<li class="min-w-0">
							<JobCard {job} static={true} layout="list" />
						</li>
					{/each}
				</ul>

				{@render paginationNav('Job list pages (bottom)')}
			</div>
		{/if}

		<footer
			class="rounded-2xl border border-primary/25 bg-linear-to-br from-primary/10 via-background to-primary/5 px-4 py-4 text-center sm:px-6"
		>
			<p class="text-xs text-muted-foreground sm:text-sm">
				Visit <a href={homeHref} class="text-primary hover:underline">{SITE_URL}</a> for complete details.
			</p>
		</footer>
	</div>
</ForceLightMode>
