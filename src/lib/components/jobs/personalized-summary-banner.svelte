<script lang="ts">
	import type { PersonalizedSummary } from '$lib/profile-options';
	import SparklesIcon from '@lucide/svelte/icons/sparkles';

	let { summary }: { summary: PersonalizedSummary } = $props();

	const pills = $derived.by(() => {
		const list: string[] = [];
		if (summary.qualificationLabel) list.push(summary.qualificationLabel);
		if (summary.degreeLabel) list.push(summary.degreeLabel);
		if (summary.domicileLabel) list.push(summary.domicileLabel);
		if (summary.age != null) {
			list.push(
				summary.ageRelaxationYears > 0
					? `Age ${summary.age} (+up to ${summary.ageRelaxationYears}y relaxation)`
					: `Age ${summary.age}`
			);
		}
		if (summary.experienceYears != null) {
			list.push(
				summary.experienceYears === 0
					? 'Fresh (0 yrs exp)'
					: `Up to ${summary.experienceYears} yr${summary.experienceYears === 1 ? '' : 's'} exp`
			);
		}
		if (summary.genderLabel) list.push(summary.genderLabel);
		for (const quota of summary.quotaLabels) {
			list.push(quota);
		}
		return list;
	});

	const interestPreview = $derived(summary.interestKeywords.slice(0, 4));
	const extraInterestCount = $derived(Math.max(0, summary.interestKeywords.length - 4));
</script>

<div
	class="mb-2.5 rounded-lg border border-emerald-600/30 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-950 dark:border-emerald-500/30 dark:bg-emerald-950/30 dark:text-emerald-100"
	role="region"
	aria-label="Personalized job matching criteria"
>
	<div class="flex flex-wrap items-center justify-between gap-2">
		<div class="flex min-w-0 items-center gap-1.5 font-medium text-emerald-900 dark:text-emerald-200">
			<SparklesIcon class="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
			<span>Matched to your profile</span>
		</div>
		<a
			href="/profile?edit=1"
			class="shrink-0 font-medium text-emerald-800 underline underline-offset-2 hover:text-emerald-950 dark:text-emerald-300 dark:hover:text-emerald-100"
		>
			Edit profile
		</a>
	</div>

	{#if pills.length > 0 || interestPreview.length > 0}
		<div class="mt-1.5 flex flex-wrap items-center gap-1">
			{#each pills as pill (pill)}
				<span
					class="inline-flex items-center rounded-full border border-emerald-600/25 bg-background/80 px-2 py-0.5 text-[11px] font-medium text-foreground dark:bg-emerald-950/60"
				>
					{pill}
				</span>
			{/each}
			{#if interestPreview.length > 0}
				<span
					class="inline-flex items-center rounded-full border border-emerald-600/25 bg-background/80 px-2 py-0.5 text-[11px] text-muted-foreground dark:bg-emerald-950/60"
				>
					Interests: {interestPreview.join(', ')}{extraInterestCount > 0
						? ` +${extraInterestCount}`
						: ''}
				</span>
			{/if}
		</div>
	{/if}

	{#if summary.missingRecommendedFields.includes('domicile')}
		<p class="mt-1.5 text-[11px] text-emerald-800/90 dark:text-emerald-300/90">
			Tip:
			<a href="/profile?edit=1" class="font-medium underline underline-offset-2">
				Add your domicile in your profile
			</a>
			for province-specific government job matches.
		</p>
	{/if}
</div>
