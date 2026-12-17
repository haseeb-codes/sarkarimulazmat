<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { onDestroy } from 'svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { debounce, SEARCH_DEBOUNCE_MS } from '$lib/debounce';
	import { filtersToHref, type FilterParams } from '$lib/jobs-utils';
	import { parseSmartSearchQuery } from '$lib/search-query';
	import SearchIcon from '@lucide/svelte/icons/search';
	import SparklesIcon from '@lucide/svelte/icons/sparkles';
	import TrendingUpIcon from '@lucide/svelte/icons/trending-up';

	type SuggestKind = 'trending' | 'title' | 'degree' | 'department' | 'portal';
	type SuggestItem = {
		label: string;
		kind: SuggestKind;
		query: string;
		count?: number;
	};

	const KIND_LABELS: Record<SuggestKind, string> = {
		trending: 'Trending',
		title: 'Job',
		degree: 'Degree',
		department: 'Dept',
		portal: 'Portal'
	};

	let { filters }: { filters: FilterParams } = $props();

	let draft = $state('');
	let focused = $state(false);
	let dropdownOpen = $state(false);
	let suggestions = $state<SuggestItem[]>([]);
	let highlightedIndex = $state(-1);
	let suggestAbort: AbortController | null = null;
	const clientSuggestCache = new Map<string, SuggestItem[]>();

	/** Trimmed q we navigated to; blocks stale/in-flight URL sync from wiping the input. */
	let pendingCommit: string | null = null;

	const smartIntent = $derived.by(() => {
		const intent = parseSmartSearchQuery(filters.q);
		if (!intent) return null;
		// Hide if every detected filter is already active and no extra query remains
		const hasNewFilter =
			(intent.grade && filters.grade !== intent.grade) ||
			(intent.domicileRegion &&
				!(
					Array.isArray(filters.domicile_region) &&
					filters.domicile_region.includes(intent.domicileRegion)
				)) ||
			(intent.portal && filters.portal !== intent.portal) ||
			(intent.permanentOnly && !filters.permanent_only) ||
			(intent.womenOnly && !filters.women_only) ||
			(intent.age != null && filters.age !== intent.age);
		return hasNewFilter ? intent : null;
	});

	$effect(() => {
		const urlQ = filters.q ?? '';

		if (pendingCommit !== null) {
			if (urlQ === pendingCommit) {
				pendingCommit = null;
				if (!focused) draft = urlQ;
			}
			return;
		}

		if (focused) return;
		draft = urlQ;
	});

	async function fetchSuggestions(rawQ: string) {
		const key = rawQ.trim().toLowerCase();
		const cached = clientSuggestCache.get(key);
		if (cached) {
			suggestions = cached;
			highlightedIndex = -1;
			return;
		}

		suggestAbort?.abort();
		const abort = new AbortController();
		suggestAbort = abort;

		try {
			const qs = key ? `?q=${encodeURIComponent(rawQ.trim())}` : '';
			const res = await fetch(`/api/search/suggest${qs}`, { signal: abort.signal });
			if (!res.ok) return;
			const data = (await res.json()) as { items?: SuggestItem[] };
			if (abort.signal.aborted) return;
			const items = Array.isArray(data.items) ? data.items : [];
			clientSuggestCache.set(key, items);
			if (clientSuggestCache.size > 40) {
				const first = clientSuggestCache.keys().next().value;
				if (first !== undefined) clientSuggestCache.delete(first);
			}
			suggestions = items;
			highlightedIndex = -1;
		} catch {
			/* aborted or offline */
		}
	}

	const scheduleSuggest = debounce((value: string) => {
		void fetchSuggestions(value);
	}, 180);

	const scheduleCommit = debounce(
		() => navigate(draft.trim() || null),
		SEARCH_DEBOUNCE_MS
	);

	onDestroy(() => {
		scheduleCommit.cancel();
		scheduleSuggest.cancel();
		suggestAbort?.abort();
	});

	function navigate(q: string | null) {
		const committed = q ?? '';
		if (committed === (filters.q ?? '')) {
			pendingCommit = null;
			return;
		}
		pendingCommit = committed;
		goto(filtersToHref({ ...filters, q, page: 1 }, page.url.pathname), {
			keepFocus: true,
			noScroll: true,
			replaceState: true
		});
	}

	function applySuggestion(item: SuggestItem) {
		scheduleCommit.cancel();
		scheduleSuggest.cancel();
		dropdownOpen = false;
		highlightedIndex = -1;

		if (item.kind === 'portal') {
			draft = '';
			pendingCommit = '';
			goto(filtersToHref({ ...filters, portal: item.label, q: null, page: 1 }, page.url.pathname), {
				keepFocus: false,
				noScroll: true
			});
			return;
		}

		draft = item.query;
		navigate(item.query);
	}

	function applySmartIntent() {
		if (!smartIntent) return;
		scheduleCommit.cancel();
		dropdownOpen = false;
		const nextQ = smartIntent.remainingQuery;
		draft = nextQ ?? '';
		pendingCommit = nextQ ?? '';
		goto(
			filtersToHref(
				{
					...filters,
					...smartIntent.patch,
					q: nextQ,
					page: 1
				},
				page.url.pathname
			),
			{
				keepFocus: false,
				noScroll: true
			}
		);
	}

	function commitNow(event?: Event) {
		event?.preventDefault();
		scheduleCommit.cancel();
		dropdownOpen = false;
		navigate(draft.trim() || null);
	}

	function onInput() {
		dropdownOpen = true;
		scheduleSuggest(draft);
		scheduleCommit();
	}

	function onFocus() {
		focused = true;
		dropdownOpen = true;
		void fetchSuggestions(draft);
	}

	function onBlur() {
		scheduleCommit.cancel();
		navigate(draft.trim() || null);
		focused = false;
		// Delay closing slightly so pointerdown/click on a suggestion registers first.
		setTimeout(() => {
			if (!focused) dropdownOpen = false;
		}, 120);
	}

	function onKeydown(event: KeyboardEvent) {
		if (!dropdownOpen || suggestions.length === 0) return;

		if (event.key === 'ArrowDown') {
			event.preventDefault();
			highlightedIndex = (highlightedIndex + 1) % suggestions.length;
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			highlightedIndex = highlightedIndex <= 0 ? suggestions.length - 1 : highlightedIndex - 1;
		} else if (event.key === 'Enter' && highlightedIndex >= 0) {
			event.preventDefault();
			const item = suggestions[highlightedIndex];
			if (item) applySuggestion(item);
		} else if (event.key === 'Escape') {
			dropdownOpen = false;
			highlightedIndex = -1;
		}
	}

	const showDropdown = $derived(dropdownOpen && suggestions.length > 0);
	const isTrendingList = $derived(suggestions.length > 0 && suggestions[0]?.kind === 'trending');
</script>

<div class="relative">
	<form
		class="flex h-9 overflow-hidden rounded-md border border-primary bg-background shadow-sm focus-within:ring-2 focus-within:ring-ring/50 lg:h-10 lg:rounded-lg lg:border-2 lg:focus-within:ring-3 xl:h-12"
		role="search"
		aria-label="Search jobs"
		onsubmit={commitNow}
	>
		<label for="jobs-search" class="sr-only">Search jobs</label>
		<Input
			id="jobs-search"
			type="search"
			name="q"
			bind:value={draft}
			oninput={onInput}
			onfocus={onFocus}
			onblur={onBlur}
			onkeydown={onKeydown}
			placeholder="Try: lecturer lahore, bps 17 ppsc, ldc, nursing…"
			class="h-full min-w-0 flex-1 rounded-none border-0 bg-transparent px-2.5 text-base shadow-none focus-visible:border-0 focus-visible:ring-0 lg:px-3 xl:px-4"
			autocomplete="off"
			aria-autocomplete="list"
			aria-expanded={showDropdown}
			aria-controls="jobs-search-suggestions"
			enterkeyhint="search"
		/>
		<Button
			type="submit"
			class="h-full shrink-0 rounded-none px-2.5 lg:px-4 xl:px-5"
			aria-label="Search"
		>
			<SearchIcon class="size-3.5 lg:size-4" aria-hidden="true" />
			<span class="hidden lg:inline">Search</span>
		</Button>
	</form>

	{#if showDropdown}
		<div
			id="jobs-search-suggestions"
			role="listbox"
			aria-label={isTrendingList ? 'Trending searches' : 'Search suggestions'}
			class="absolute inset-x-0 top-full z-50 mt-1 overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-lg"
		>
			{#if isTrendingList}
				<div
					class="flex items-center gap-1.5 border-b border-border/60 px-3 py-1.5 text-[11px] font-medium text-muted-foreground"
				>
					<TrendingUpIcon class="size-3" aria-hidden="true" />
					<span>Popular searches</span>
				</div>
			{/if}
			<ul class="max-h-72 overflow-y-auto py-1">
				{#each suggestions as item, idx (`${item.kind}:${item.label}`)}
					<li>
						<button
							type="button"
							role="option"
							aria-selected={highlightedIndex === idx}
							onmousedown={(e) => {
								e.preventDefault();
								applySuggestion(item);
							}}
							class="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm transition-colors {highlightedIndex ===
							idx
								? 'bg-accent text-accent-foreground'
								: 'hover:bg-accent/60'}"
						>
							<span class="flex min-w-0 items-center gap-2">
								{#if item.kind === 'trending'}
									<TrendingUpIcon class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
								{:else}
									<SearchIcon class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
								{/if}
								<span class="truncate">{item.label}</span>
							</span>
							<span class="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
								{#if item.count != null}
									<span class="tabular-nums">{item.count}</span>
								{/if}
								<span class="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium">
									{KIND_LABELS[item.kind]}
								</span>
							</span>
						</button>
					</li>
				{/each}
			</ul>
		</div>
	{/if}

	{#if smartIntent}
		<div class="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
			<button
				type="button"
				onclick={applySmartIntent}
				class="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/5 px-2.5 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/10"
			>
				<SparklesIcon class="size-3 shrink-0" aria-hidden="true" />
				<span>
					Apply as filter: {smartIntent.labels.join(' · ')}{smartIntent.remainingQuery
						? ` + "${smartIntent.remainingQuery}"`
						: ''}
				</span>
			</button>
		</div>
	{/if}
</div>
