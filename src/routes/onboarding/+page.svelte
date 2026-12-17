<script lang="ts">
	import { browser } from '$app/environment';
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import { onDestroy } from 'svelte';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Label } from '$lib/components/ui/label/index.js';
	import { NativeSelect } from '$lib/components/ui/native-select/index.js';
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '$lib/components/ui/card/index.js';
	import ProfileChipPicker from '$lib/components/profile-chip-picker.svelte';
	import ProfileQuotaFields from '$lib/components/profile-quota-fields.svelte';
	import { DEFAULT_PROFILE_RELIGION } from '$lib/profile-quota';
	import {
		EXPERIENCE_YEARS_MAX,
		EXPERIENCE_YEARS_MIN,
		normalizeProfileDomicile
	} from '$lib/profile-options';
	import { getUserDomicile, setUserDomicile, USER_DOMICILE_NONE } from '$lib/user-domicile';
	import type { OnboardingStage } from '$lib/server/user-profile';

	let { data, form } = $props();

	let submitting = $state(false);
	let stage = $state<OnboardingStage>(data.initialStage);
	let keywordInput = $state('');
	let keywords = $state<string[]>([...data.jobInterests]);
	let religion = $state(data.values.religion ?? DEFAULT_PROFILE_RELIGION);
	let hasDisability = $state(data.values.hasDisability ?? false);
	let domicileRegion = $state(data.values.domicileRegion ?? '');
	let isExServiceman = $state(data.values.isExServiceman ?? false);
	let isGovtServant = $state(data.values.isGovtServant ?? false);
	let additionalDegrees = $state<string[]>([...data.values.additionalDegrees]);
	let certificationsLicenses = $state<string[]>([...data.values.certificationsLicenses]);
	let onboardingComplete = $state(false);
	let redirectSeconds = $state(5);
	let redirectTimer: ReturnType<typeof setInterval> | null = null;

	const HOME_PERSONALIZED_HREF = '/?personalized=1';

	const stageMeta = {
		1: { title: 'About you', description: 'Basic details and domicile used for govt eligibility.' },
		2: {
			title: 'Qualifications & experience',
			description: 'Tell us your education, field, experience, and any licenses.'
		},
		3: {
			title: 'Job interests',
			description: 'Add keywords for roles or fields you want to see.'
		}
	} as const;

	/** Native date pickers open on the current value; default empty DOB to 22 years ago. */
	function yearsAgoDateInput(years: number): string {
		const date = new Date();
		date.setFullYear(date.getFullYear() - years);
		const year = date.getFullYear();
		const month = String(date.getMonth() + 1).padStart(2, '0');
		const day = String(date.getDate()).padStart(2, '0');
		return `${year}-${month}-${day}`;
	}

	const defaultDob = yearsAgoDateInput(22);
	const dobValue = $derived((form?.dateOfBirth ?? data.values.dateOfBirth) || defaultDob);
	const genderValue = $derived(form?.gender ?? data.values.gender);
	const whatsappValue = $derived(form?.whatsappNumber ?? data.values.whatsappNumber);
	const educationValue = $derived(form?.highestDegree ?? data.values.highestDegree);
	const degreeTitleValue = $derived(form?.degreeTitle ?? data.values.degreeTitle);
	const degreeSpecializationValue = $derived(
		form?.degreeSpecialization ?? data.values.degreeSpecialization
	);
	const yearsOfExperienceValue = $derived(
		form?.yearsOfExperience ?? String(data.values.yearsOfExperience ?? 0)
	);
	const preferredEmploymentValue = $derived(
		form?.preferredEmploymentType ?? data.values.preferredEmploymentType ?? ''
	);

	// Pre-fill domicile from localStorage if the user already picked one on the homepage.
	$effect(() => {
		if (!browser || domicileRegion) return;
		const stored = getUserDomicile();
		if (stored && stored !== USER_DOMICILE_NONE) {
			const normalized = normalizeProfileDomicile(stored);
			if (normalized) domicileRegion = normalized;
		}
	});

	$effect(() => {
		if (typeof form?.stage === 'number') {
			stage = form.stage as OnboardingStage;
		}

		if (form?.keywords && Array.isArray(form.keywords)) {
			keywords = form.keywords.map(String);
		}

		if (form?.stage === 1) {
			if (form.religion) religion = String(form.religion);
			if (typeof form.hasDisability === 'boolean') hasDisability = form.hasDisability;
			if (typeof form.domicileRegion === 'string') domicileRegion = form.domicileRegion;
			if (typeof form.isExServiceman === 'boolean') isExServiceman = form.isExServiceman;
			if (typeof form.isGovtServant === 'boolean') isGovtServant = form.isGovtServant;
		}

		if (form?.stage === 2) {
			if (Array.isArray(form.additionalDegrees)) {
				additionalDegrees = form.additionalDegrees.map(String);
			}
			if (Array.isArray(form.certificationsLicenses)) {
				certificationsLicenses = form.certificationsLicenses.map(String);
			}
		}
	});

	onDestroy(() => {
		if (redirectTimer) clearInterval(redirectTimer);
	});

	function startHomeRedirectCountdown() {
		onboardingComplete = true;
		redirectSeconds = 5;
		if (redirectTimer) clearInterval(redirectTimer);
		redirectTimer = setInterval(() => {
			redirectSeconds -= 1;
			if (redirectSeconds <= 0) {
				if (redirectTimer) clearInterval(redirectTimer);
				redirectTimer = null;
				void goto(HOME_PERSONALIZED_HREF);
			}
		}, 1000);
	}

	function addKeyword() {
		const value = keywordInput.trim();
		if (!value) return;

		const exists = keywords.some((keyword) => keyword.toLowerCase() === value.toLowerCase());
		if (exists) {
			keywordInput = '';
			return;
		}

		keywords = [...keywords, value];
		keywordInput = '';
	}

	function removeKeyword(index: number) {
		keywords = keywords.filter((_, i) => i !== index);
	}

	function handleKeywordKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter') {
			event.preventDefault();
			addKeyword();
		}
	}

	function goBack() {
		if (stage > 1) stage = (stage - 1) as OnboardingStage;
	}
</script>

<svelte:head>
	<title>Complete your profile — Sarkari Mulazmat</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<article class="mx-auto max-w-lg space-y-6">
	{#if onboardingComplete}
		<Card>
			<CardHeader>
				<CardTitle>Profile saved</CardTitle>
				<CardDescription>
					Your profile is ready. Personalized job matching is turned on for you.
				</CardDescription>
			</CardHeader>
			<CardContent class="space-y-4">
				<p
					class="rounded-lg border border-emerald-600/30 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200"
					role="status"
					aria-live="polite"
				>
					You will be redirected to the home page in
					<span class="font-semibold tabular-nums">{redirectSeconds}</span>
					second{redirectSeconds === 1 ? '' : 's'} with Personalized Jobs turned on.
				</p>
				<Button href={HOME_PERSONALIZED_HREF} class="w-full">Go to personalized jobs now</Button>
			</CardContent>
		</Card>
	{:else}
		<div class="space-y-2">
			<h1>Complete your profile</h1>
			<p class="text-sm leading-relaxed text-muted-foreground">
				Step {stage} of 3 — {stageMeta[stage].description}
			</p>
			<div class="flex gap-2" aria-hidden="true">
				{#each [1, 2, 3] as step (step)}
					<div
						class="h-1.5 flex-1 rounded-full transition-colors {step <= stage
							? 'bg-primary'
							: 'bg-muted'}"
					></div>
				{/each}
			</div>
		</div>

		<Card>
			<CardHeader>
				<CardTitle>{stageMeta[stage].title}</CardTitle>
				<CardDescription>
					{#if data.profile?.name}
						Signed in as {data.profile.name}
					{:else if data.profile?.email}
						Signed in as {data.profile.email}
					{/if}
				</CardDescription>
			</CardHeader>
			<CardContent>
				{#if form?.error}
					<p
						class="mb-4 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
						role="alert"
					>
						{form.error}
					</p>
				{/if}

				{#if stage === 1}
					<form
						method="POST"
						action="?/stage1"
						class="space-y-4"
						use:enhance={() => {
							submitting = true;
							return async ({ result, update }) => {
								await update();
								submitting = false;
								if (result.type === 'success' && result.data) {
									if (
										'domicileRegion' in result.data &&
										typeof result.data.domicileRegion === 'string'
									) {
										const normalized = normalizeProfileDomicile(result.data.domicileRegion);
										if (normalized) setUserDomicile(normalized);
									}
									if ('stage' in result.data) {
										stage = result.data.stage as OnboardingStage;
									}
								}
							};
						}}
					>
						<div class="space-y-2">
							<Label for="profile-dob" required>Date of birth</Label>
							<Input
								id="profile-dob"
								name="date_of_birth"
								type="date"
								required
								value={dobValue}
								disabled={submitting}
							/>
						</div>

						<div class="grid gap-4 sm:grid-cols-2">
							<div class="space-y-2">
								<Label for="profile-gender" required>Gender</Label>
								<NativeSelect
									id="profile-gender"
									name="gender"
									required
									disabled={submitting}
									class={!genderValue ? 'text-muted-foreground' : undefined}
								>
									<option value="" disabled selected={!genderValue}>Select gender</option>
									{#each data.genders as option (option.value)}
										<option value={option.value} selected={genderValue === option.value}>
											{option.label}
										</option>
									{/each}
								</NativeSelect>
							</div>

							<div class="space-y-2">
								<Label for="profile-domicile" required>Domicile</Label>
								<NativeSelect
									id="profile-domicile"
									name="domicile_region"
									required
									disabled={submitting}
									value={domicileRegion}
									onchange={(e) => (domicileRegion = e.currentTarget.value)}
									class={!domicileRegion ? 'text-muted-foreground' : undefined}
								>
									<option value="" disabled selected={!domicileRegion}>Select domicile</option>
									{#each data.domicileOptions as option (option.value)}
										<option value={option.value} selected={domicileRegion === option.value}>
											{option.label}
										</option>
									{/each}
								</NativeSelect>
							</div>
						</div>

						<div class="space-y-2">
							<Label for="profile-whatsapp" required>WhatsApp number</Label>
							<Input
								id="profile-whatsapp"
								name="whatsapp_number"
								type="tel"
								required
								autocomplete="tel"
								inputmode="tel"
								placeholder="e.g. 03001234567"
								value={whatsappValue}
								disabled={submitting}
							/>
						</div>

						<ProfileQuotaFields bind:religion bind:hasDisability disabled={submitting} />

						<div class="space-y-2.5 rounded-lg border border-border bg-muted/20 p-4">
							<div class="space-y-0.5">
								<p class="text-sm font-medium text-foreground">Government service status (optional)</p>
								<p class="text-xs text-muted-foreground">
									Used for government age relaxation and ex-serviceman reserved posts.
								</p>
							</div>
							<label class="flex items-center gap-2.5 text-sm">
								<input
									type="checkbox"
									name="is_govt_servant"
									bind:checked={isGovtServant}
									disabled={submitting}
									class="size-4 rounded border border-input"
								/>
								<span>Currently serving regular government servant</span>
							</label>
							<label class="flex items-center gap-2.5 text-sm">
								<input
									type="checkbox"
									name="is_ex_serviceman"
									bind:checked={isExServiceman}
									disabled={submitting}
									class="size-4 rounded border border-input"
								/>
								<span>Retired military officer / Ex-serviceman</span>
							</label>
						</div>

						<Button type="submit" class="w-full" disabled={submitting}>
							{submitting ? 'Saving…' : 'Continue'}
						</Button>
					</form>
				{:else if stage === 2}
					<form
						method="POST"
						action="?/stage2"
						class="space-y-4"
						use:enhance={() => {
							submitting = true;
							return async ({ result, update }) => {
								await update();
								submitting = false;
								if (result.type === 'success' && result.data && 'stage' in result.data) {
									stage = result.data.stage as OnboardingStage;
								}
							};
						}}
					>
						<div class="space-y-2">
							<Label for="profile-education" required>Highest qualification</Label>
							<NativeSelect
								id="profile-education"
								name="highest_degree"
								required
								disabled={submitting}
								class={!educationValue ? 'text-muted-foreground' : undefined}
							>
								<option value="" disabled selected={!educationValue}>Select qualification level</option>
								{#each data.educationLevels as level (level.value)}
									<option value={level.value} selected={educationValue === level.value}>
										{level.label}
									</option>
								{/each}
							</NativeSelect>
						</div>

						<div class="space-y-2">
							<Label for="profile-degree-title" required>Qualification degree</Label>
							<Input
								id="profile-degree-title"
								name="degree_title"
								type="text"
								required
								autocomplete="off"
								placeholder="e.g. BS Computer Science, MBBS, Civil Engineering"
								value={degreeTitleValue}
								disabled={submitting}
							/>
						</div>

						<div class="space-y-2">
							<Label for="profile-degree-specialization">Degree specialization (optional)</Label>
							<Input
								id="profile-degree-specialization"
								name="degree_specialization"
								type="text"
								list="onboarding-specialization-list"
								autocomplete="off"
								placeholder="Start typing e.g. Computer Science, Civil, Finance"
								value={degreeSpecializationValue}
								disabled={submitting}
							/>
							<datalist id="onboarding-specialization-list">
								{#each data.specializations as spec (spec)}
									<option value={spec}></option>
								{/each}
							</datalist>
						</div>

						<div class="grid gap-4 sm:grid-cols-2">
							<div class="space-y-2">
								<Label for="profile-experience">Years of experience</Label>
								<Input
									id="profile-experience"
									name="years_of_experience"
									type="number"
									min={EXPERIENCE_YEARS_MIN}
									max={EXPERIENCE_YEARS_MAX}
									inputmode="numeric"
									value={yearsOfExperienceValue}
									disabled={submitting}
								/>
								<p class="text-xs text-muted-foreground">Enter 0 if you are a fresh graduate.</p>
							</div>

							<div class="space-y-2">
								<Label for="profile-employment-type">Job type preference</Label>
								<NativeSelect
									id="profile-employment-type"
									name="preferred_employment_type"
									disabled={submitting}
								>
									{#each data.preferredEmploymentOptions as option (option.value)}
										<option value={option.value} selected={preferredEmploymentValue === option.value}>
											{option.label}
										</option>
									{/each}
								</NativeSelect>
							</div>
						</div>

						<details class="rounded-lg border border-border bg-muted/20 p-4">
							<summary class="cursor-pointer text-sm font-medium text-foreground">
								Additional degrees, licenses & certifications (optional)
							</summary>
							<div class="mt-4 space-y-4">
								<ProfileChipPicker
									id="onboarding-additional-degree"
									name="additional_degree"
									label="Additional degrees or diplomas"
									description="e.g. B.Ed, LLB, DAE, DIT, MBA, FCPS — helps match multi-qualification posts."
									placeholder="e.g. B.Ed"
									suggestions={data.additionalDegreeSuggestions}
									bind:items={additionalDegrees}
									disabled={submitting}
								/>

								<ProfileChipPicker
									id="onboarding-certification"
									name="certification_license"
									label="Licenses & certifications"
									description="Select registrations or licenses you hold (PEC, PMDC, PNC, LTV/HTV, DIT, etc.)."
									placeholder="e.g. PEC Registration"
									suggestions={data.certificationSuggestions}
									bind:items={certificationsLicenses}
									disabled={submitting}
								/>
							</div>
						</details>

						<div class="flex gap-3">
							<Button type="button" variant="outline" onclick={goBack} disabled={submitting}>
								Back
							</Button>
							<Button type="submit" class="flex-1" disabled={submitting}>
								{submitting ? 'Saving…' : 'Continue'}
							</Button>
						</div>
					</form>
				{:else}
					<form
						method="POST"
						action="?/stage3"
						class="space-y-4"
						use:enhance={() => {
							submitting = true;
							return async ({ result, update }) => {
								submitting = false;
								if (result.type === 'success' && result.data && result.data.completed) {
									startHomeRedirectCountdown();
									return;
								}
								await update();
								if (result.type === 'failure' && result.data && 'stage' in result.data) {
									stage = result.data.stage as OnboardingStage;
								}
							};
						}}
					>
						<div class="space-y-2">
							<Label for="job-keyword" required>Job interest keywords</Label>
							<p class="text-sm text-muted-foreground">
								Add topics like data science, lecturer, software engineer, legal, or assistant.
								Press Enter or click Add after each one.
							</p>
							<div class="flex gap-2">
								<Input
									id="job-keyword"
									type="text"
									autocomplete="off"
									placeholder="e.g. data science"
									bind:value={keywordInput}
									onkeydown={handleKeywordKeydown}
									disabled={submitting}
								/>
								<Button type="button" variant="secondary" onclick={addKeyword} disabled={submitting}>
									Add
								</Button>
							</div>
						</div>

						{#if keywords.length > 0}
							<div class="flex flex-wrap gap-2">
								{#each keywords as keyword, index (keyword + index)}
									<Badge variant="secondary" class="gap-1 pr-1">
										{keyword}
										<button
											type="button"
											class="rounded-sm px-1 text-muted-foreground hover:text-foreground"
											aria-label="Remove {keyword}"
											onclick={() => removeKeyword(index)}
											disabled={submitting}
										>
											×
										</button>
									</Badge>
								{/each}
							</div>
						{:else}
							<p class="text-sm text-muted-foreground">No keywords added yet.</p>
						{/if}

						{#each keywords as keyword (keyword)}
							<input type="hidden" name="keyword" value={keyword} />
						{/each}

						<label class="flex items-start gap-3 text-sm leading-relaxed">
							<input
								type="checkbox"
								name="consent"
								required
								disabled={submitting}
								class="mt-0.5 size-4 rounded border border-input"
							/>
							<span>
								I consent to Sarkari Mulazmat storing my profile data and sending me job-match emails.
								I can edit or delete my profile and unsubscribe at any time.
							</span>
						</label>

						<div class="flex gap-3">
							<Button type="button" variant="outline" onclick={goBack} disabled={submitting}>
								Back
							</Button>
							<Button type="submit" class="flex-1" disabled={submitting || keywords.length === 0}>
								{submitting ? 'Saving…' : 'Save profile'}
							</Button>
						</div>
					</form>
				{/if}
			</CardContent>
		</Card>
	{/if}
</article>
