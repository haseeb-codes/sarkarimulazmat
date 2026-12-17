<script lang="ts">
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import { Label } from '$lib/components/ui/label/index.js';
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '$lib/components/ui/card/index.js';
	import CircleCheckIcon from '@lucide/svelte/icons/circle-check';
	import ProfileChipPicker from '$lib/components/profile-chip-picker.svelte';
	import ProfileQuotaFields from '$lib/components/profile-quota-fields.svelte';
	import { DEFAULT_PROFILE_RELIGION } from '$lib/profile-quota';
	import {
		EXPERIENCE_YEARS_MAX,
		EXPERIENCE_YEARS_MIN,
		getProfileDomicileLabel,
		normalizeProfileDomicile
	} from '$lib/profile-options';
	import { setUserDomicile } from '$lib/user-domicile';

	let { data, form } = $props();

	let submitting = $state(false);
	let deleting = $state(false);
	let editing = $state(page.url.searchParams.get('edit') === '1');
	let keywordInput = $state('');
	let keywords = $state<string[]>([...data.jobInterests]);
	let religion = $state(data.values.religion ?? DEFAULT_PROFILE_RELIGION);
	let hasDisability = $state(data.values.hasDisability ?? false);
	let domicileRegion = $state(data.values.domicileRegion ?? '');
	let isExServiceman = $state(data.values.isExServiceman ?? false);
	let isGovtServant = $state(data.values.isGovtServant ?? false);
	let additionalDegrees = $state<string[]>([...data.values.additionalDegrees]);
	let certificationsLicenses = $state<string[]>([...data.values.certificationsLicenses]);

	const justSaved = $derived(
		page.url.searchParams.get('saved') === '1' || form?.success === true
	);

	const dobValue = $derived(form?.dateOfBirth ?? data.values.dateOfBirth);
	const educationValue = $derived(form?.highestDegree ?? data.values.highestDegree);
	const degreeTitleValue = $derived(form?.degreeTitle ?? data.values.degreeTitle);
	const degreeSpecializationValue = $derived(
		form?.degreeSpecialization ?? data.values.degreeSpecialization
	);
	const whatsappValue = $derived(form?.whatsappNumber ?? data.values.whatsappNumber);
	const genderValue = $derived(form?.gender ?? data.values.gender);
	const yearsOfExperienceValue = $derived(
		form?.yearsOfExperience ?? data.values.yearsOfExperience ?? '0'
	);
	const preferredEmploymentValue = $derived(
		form?.preferredEmploymentType ?? data.values.preferredEmploymentType ?? ''
	);

	const savedDomicileLabel = $derived(getProfileDomicileLabel(data.values.domicileRegion));

	$effect(() => {
		if (form?.keywords && Array.isArray(form.keywords)) {
			keywords = form.keywords.map(String);
		}
		if (form?.additionalDegrees && Array.isArray(form.additionalDegrees)) {
			additionalDegrees = form.additionalDegrees.map(String);
		}
		if (form?.certificationsLicenses && Array.isArray(form.certificationsLicenses)) {
			certificationsLicenses = form.certificationsLicenses.map(String);
		}
		if (form?.religion) religion = String(form.religion);
		if (typeof form?.hasDisability === 'boolean') hasDisability = form.hasDisability;
		if (typeof form?.domicileRegion === 'string') domicileRegion = form.domicileRegion;
		if (typeof form?.isExServiceman === 'boolean') isExServiceman = form.isExServiceman;
		if (typeof form?.isGovtServant === 'boolean') isGovtServant = form.isGovtServant;

		if (form?.success) {
			const normalizedDomicile = normalizeProfileDomicile(form.domicileRegion);
			if (normalizedDomicile) setUserDomicile(normalizedDomicile);
			editing = false;
			if (page.url.searchParams.get('edit') === '1' || page.url.searchParams.get('saved') !== '1') {
				goto('/profile?saved=1', { replaceState: true, keepFocus: true, noScroll: true });
			}
		}
	});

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

	function startEditing() {
		editing = true;
		if (page.url.searchParams.has('saved')) {
			goto('/profile?edit=1', { replaceState: true, keepFocus: true, noScroll: true });
		}
	}

	function cancelEditing() {
		editing = false;
		keywords = [...data.jobInterests];
		keywordInput = '';
		religion = data.values.religion ?? DEFAULT_PROFILE_RELIGION;
		hasDisability = data.values.hasDisability ?? false;
		domicileRegion = data.values.domicileRegion ?? '';
		isExServiceman = data.values.isExServiceman ?? false;
		isGovtServant = data.values.isGovtServant ?? false;
		additionalDegrees = [...data.values.additionalDegrees];
		certificationsLicenses = [...data.values.certificationsLicenses];
		goto('/profile', { replaceState: true, keepFocus: true, noScroll: true });
	}
</script>

<svelte:head>
	<title>Your profile — Sarkari Mulazmat</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<article class="mx-auto max-w-lg space-y-6">
	<div class="space-y-2">
		<h1>Your profile</h1>
		<p class="text-sm leading-relaxed text-muted-foreground">
			{#if editing}
				Update the details we use to match government jobs to your background.
			{:else}
				Your profile details are saved and ready for personalized job matching.
			{/if}
		</p>
	</div>

	{#if !editing}
		<Card>
			<CardContent class="space-y-5 pt-6">
				<div
					class="flex flex-col items-center gap-3 rounded-lg border border-primary/30 bg-primary/10 px-6 py-6 text-center"
					role="status"
				>
					<CircleCheckIcon class="size-9 text-primary" aria-hidden="true" />
					<div class="space-y-1">
						<p class="text-base font-medium text-primary">
							{#if justSaved}
								Your profile has been saved successfully.
							{:else}
								Your profile is complete.
							{/if}
						</p>
						<p class="text-sm leading-relaxed text-muted-foreground">
							Personalized Jobs matches listings using your qualification, degree, experience,
							domicile, age relaxation, quotas, and job interests.
						</p>
					</div>
				</div>

				<dl class="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-lg border border-border bg-muted/20 p-4 text-sm">
					<div>
						<dt class="text-xs text-muted-foreground">Qualification</dt>
						<dd class="font-medium">{data.values.highestDegree || '—'}</dd>
					</div>
					<div>
						<dt class="text-xs text-muted-foreground">Degree</dt>
						<dd class="font-medium">
							{data.values.degreeTitle || '—'}
							{#if data.values.degreeSpecialization}
								<span class="text-muted-foreground">({data.values.degreeSpecialization})</span>
							{/if}
						</dd>
					</div>
					<div>
						<dt class="text-xs text-muted-foreground">Domicile</dt>
						<dd class="font-medium">{savedDomicileLabel ?? 'Not set'}</dd>
					</div>
					<div>
						<dt class="text-xs text-muted-foreground">Experience</dt>
						<dd class="font-medium">
							{Number(data.values.yearsOfExperience) === 0
								? 'Fresh (0 yrs)'
								: `${data.values.yearsOfExperience} yr${Number(data.values.yearsOfExperience) === 1 ? '' : 's'}`}
						</dd>
					</div>
					{#if data.values.additionalDegrees.length > 0}
						<div class="col-span-2">
							<dt class="text-xs text-muted-foreground">Additional degrees</dt>
							<dd class="mt-1 flex flex-wrap gap-1">
								{#each data.values.additionalDegrees as deg (deg)}
									<Badge variant="outline">{deg}</Badge>
								{/each}
							</dd>
						</div>
					{/if}
					{#if data.values.certificationsLicenses.length > 0}
						<div class="col-span-2">
							<dt class="text-xs text-muted-foreground">Licenses & certifications</dt>
							<dd class="mt-1 flex flex-wrap gap-1">
								{#each data.values.certificationsLicenses as cert (cert)}
									<Badge variant="outline">{cert}</Badge>
								{/each}
							</dd>
						</div>
					{/if}
					{#if data.jobInterests.length > 0}
						<div class="col-span-2">
							<dt class="text-xs text-muted-foreground">Job interests</dt>
							<dd class="mt-1 flex flex-wrap gap-1">
								{#each data.jobInterests as kw (kw)}
									<Badge variant="secondary">{kw}</Badge>
								{/each}
							</dd>
						</div>
					{/if}
				</dl>

				<div class="flex flex-col gap-2 sm:flex-row">
					<Button href="/?personalized=1" class="flex-1">View personalized jobs</Button>
					<Button variant="outline" class="flex-1" onclick={startEditing}>Edit profile</Button>
				</div>
			</CardContent>
		</Card>
	{:else}
		<Card>
			<CardHeader>
				<CardTitle>Edit profile</CardTitle>
				<CardDescription>
					{#if data.profile.name}
						{data.profile.name} · {data.profile.email}
					{:else}
						{data.profile.email}
					{/if}
				</CardDescription>
			</CardHeader>
			<CardContent>
				<form
					method="POST"
					action="?/update"
					class="space-y-4"
					use:enhance={() => {
						submitting = true;
						return async ({ update }) => {
							await update();
							submitting = false;
						};
					}}
				>
					{#if form?.error}
						<p
							class="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
							role="alert"
						>
							{form.error}
						</p>
					{/if}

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
							<select
								id="profile-gender"
								name="gender"
								required
								disabled={submitting}
								class="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
							>
								{#each data.genders as option (option.value)}
									<option value={option.value} selected={genderValue === option.value}>
										{option.label}
									</option>
								{/each}
							</select>
						</div>

						<div class="space-y-2">
							<Label for="profile-domicile">Domicile</Label>
							<select
								id="profile-domicile"
								name="domicile_region"
								bind:value={domicileRegion}
								disabled={submitting}
								class="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
							>
								<option value="">Any / Not set</option>
								{#each data.domicileOptions as option (option.value)}
									<option value={option.value}>{option.label}</option>
								{/each}
							</select>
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

					<div class="space-y-2">
						<Label for="profile-education" required>Highest qualification</Label>
						<select
							id="profile-education"
							name="highest_degree"
							required
							disabled={submitting}
							class="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
						>
							{#each data.educationLevels as level (level.value)}
								<option value={level.value} selected={educationValue === level.value}>
									{level.label}
								</option>
							{/each}
						</select>
					</div>

					<div class="space-y-2">
						<Label for="profile-degree-title" required>Qualification degree</Label>
						<Input
							id="profile-degree-title"
							name="degree_title"
							type="text"
							required
							autocomplete="off"
							placeholder="e.g. BS Computer Science, MBBS"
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
							list="profile-specialization-list"
							autocomplete="off"
							placeholder="e.g. Computer Science, Civil Engineering"
							value={degreeSpecializationValue}
							disabled={submitting}
						/>
						<datalist id="profile-specialization-list">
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
							<p class="text-xs text-muted-foreground">0 = fresh graduate</p>
						</div>

						<div class="space-y-2">
							<Label for="profile-employment-type">Job type preference</Label>
							<select
								id="profile-employment-type"
								name="preferred_employment_type"
								disabled={submitting}
								class="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-xs transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
							>
								{#each data.preferredEmploymentOptions as option (option.value)}
									<option value={option.value} selected={preferredEmploymentValue === option.value}>
										{option.label}
									</option>
								{/each}
							</select>
						</div>
					</div>

					<div class="space-y-4 rounded-lg border border-border bg-muted/20 p-4">
						<ProfileChipPicker
							id="profile-additional-degree"
							name="additional_degree"
							label="Additional degrees or diplomas (optional)"
							description="e.g. B.Ed, LLB, DAE, DIT, MBA, FCPS."
							placeholder="e.g. B.Ed"
							suggestions={data.additionalDegreeSuggestions}
							bind:items={additionalDegrees}
							disabled={submitting}
						/>

						<ProfileChipPicker
							id="profile-certification"
							name="certification_license"
							label="Licenses & certifications (optional)"
							description="PEC, PMDC, PNC, Bar Council, LTV/HTV, DIT, Shorthand, etc."
							placeholder="e.g. PEC Registration"
							suggestions={data.certificationSuggestions}
							bind:items={certificationsLicenses}
							disabled={submitting}
						/>
					</div>

					<ProfileQuotaFields bind:religion bind:hasDisability disabled={submitting} />

					<div class="space-y-2.5 rounded-lg border border-border bg-muted/20 p-4">
						<div class="space-y-0.5">
							<p class="text-sm font-medium text-foreground">Government service status</p>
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

					<div class="space-y-2">
						<Label for="profile-job-keyword" required>Job interest keywords</Label>
						<div class="flex gap-2">
							<Input
								id="profile-job-keyword"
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
						{#if keywords.length > 0}
							<div class="flex flex-wrap gap-2 pt-1">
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
						{/if}
					</div>

					{#each keywords as keyword (keyword)}
						<input type="hidden" name="keyword" value={keyword} />
					{/each}

					<label class="flex items-start gap-3 text-sm leading-relaxed">
						<input
							type="checkbox"
							name="consent"
							required
							checked
							disabled={submitting}
							class="mt-0.5 size-4 rounded border border-input"
						/>
						<span>
							I consent to Sarkari Mulazmat storing my profile data and sending me job-match emails.
						</span>
					</label>

					<div class="flex gap-3">
						<Button type="button" variant="outline" onclick={cancelEditing} disabled={submitting}>
							Cancel
						</Button>
						<Button type="submit" class="flex-1" disabled={submitting || keywords.length === 0}>
							{submitting ? 'Saving…' : 'Save changes'}
						</Button>
					</div>
				</form>
			</CardContent>
		</Card>

		<Card>
			<CardHeader>
				<CardTitle>Delete profile</CardTitle>
				<CardDescription>
					Removes your profile and saved searches. You can sign in again later with Google.
				</CardDescription>
			</CardHeader>
			<CardContent>
				<form
					method="POST"
					action="?/delete"
					use:enhance={() => {
						if (!confirm('Delete your profile and saved searches? This cannot be undone.')) {
							return () => {};
						}
						deleting = true;
						return async ({ update }) => {
							await update();
							deleting = false;
						};
					}}
				>
					<Button type="submit" variant="destructive" disabled={deleting}>
						{deleting ? 'Deleting…' : 'Delete profile'}
					</Button>
				</form>
			</CardContent>
		</Card>
	{/if}
</article>
