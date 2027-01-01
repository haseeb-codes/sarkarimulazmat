<script lang="ts">
	import { page } from '$app/state';
	import CalendarIcon from '@lucide/svelte/icons/calendar';
	import ClockIcon from '@lucide/svelte/icons/clock';

	const title = 'Temporarily Unavailable — Sarkari Mulazmat';
	const description =
		'Sarkari Mulazmat is temporarily unavailable and will be back online by January 15, 2027.';
	const canonical = $derived(new URL('/', page.url.origin).href);
</script>

<svelte:head>
	<title>{title}</title>
	<meta name="description" content={description} />
	<link rel="canonical" href={canonical} />
	<meta property="og:title" content={title} />
	<meta property="og:description" content={description} />
	<meta property="og:type" content="website" />
	<meta property="og:url" content={page.url.href} />
	<meta name="twitter:card" content="summary" />
</svelte:head>

<section
	class="mx-auto flex min-h-[60vh] max-w-2xl flex-col items-center justify-center px-2 py-10 text-center sm:py-16"
	aria-labelledby="unavailable-heading"
>
	<div
		class="w-full rounded-xl border border-border bg-card p-6 shadow-sm sm:p-10"
	>
		<div
			class="mx-auto mb-5 inline-flex items-center gap-2 rounded-full bg-primary/10 px-3.5 py-1.5 text-xs font-semibold tracking-wide text-primary uppercase"
		>
			<ClockIcon class="size-3.5" aria-hidden="true" />
			<span>Temporarily Unavailable</span>
		</div>

		<h1 id="unavailable-heading" class="text-2xl font-semibold tracking-tight sm:text-3xl">
			Website Unavailable Until January 15, 2027
		</h1>

		<p class="mx-auto mt-3 max-w-lg text-sm leading-relaxed text-muted-foreground sm:text-base">
			Sarkari Mulazmat is currently unavailable. We apologize for the inconvenience and thank you
			for your patience — please check back once we are back online.
		</p>

		<div
			class="mx-auto mt-6 inline-flex items-center gap-3 rounded-lg border border-border bg-muted/50 px-5 py-3.5 text-left"
		>
			<div
				class="flex size-10 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary"
			>
				<CalendarIcon class="size-5" aria-hidden="true" />
			</div>
			<div>
				<p class="text-xs font-medium tracking-wide text-muted-foreground uppercase">
					Expected Return Date
				</p>
				<p class="text-base font-semibold text-foreground sm:text-lg">
					January 15, 2027
				</p>
			</div>
		</div>
	</div>
</section>
