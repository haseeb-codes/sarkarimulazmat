import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { DEGREE_SPECIALIZATIONS } from '$lib/degree-specializations';
import { getFilterOptions } from '$lib/server/jobs';
import {
	getJobInterestKeywords,
	getOnboardingStage,
	getProfileById,
	isProfileComplete,
	PROFILE_GENDERS,
	replaceJobInterestKeywords,
	updateUserProfile,
	validateStage1Fields,
	validateStage2Fields,
	validateStage3Fields
} from '$lib/server/user-profile';
import { DEFAULT_PROFILE_RELIGION, parseDisabilityFormValue } from '$lib/profile-quota';
import {
	COMMON_ADDITIONAL_DEGREES,
	COMMON_CERTIFICATIONS_LICENSES,
	PREFERRED_EMPLOYMENT_OPTIONS,
	PROFILE_DOMICILE_OPTIONS,
	PROFILE_EDUCATION_LEVELS
} from '$lib/profile-options';

function formatDateInput(date: Date | null | undefined): string {
	return date ? date.toISOString().slice(0, 10) : '';
}

function parseBoolForm(value: FormDataEntryValue | null): boolean {
	return value === 'on' || value === 'true' || value === '1';
}

export const load: PageServerLoad = async ({ locals }) => {
	const session = await locals.auth();
	if (!session?.user?.id) {
		redirect(303, '/login');
	}

	const userId = session.user.id;

	if (await isProfileComplete(userId)) {
		redirect(303, '/?personalized=1');
	}

	const [profile, jobInterests] = await Promise.all([
		getProfileById(userId),
		getJobInterestKeywords(userId)
	]);

	return {
		profile,
		initialStage: getOnboardingStage(profile),
		jobInterests,
		educationLevels: PROFILE_EDUCATION_LEVELS,
		domicileOptions: PROFILE_DOMICILE_OPTIONS,
		specializations: DEGREE_SPECIALIZATIONS,
		additionalDegreeSuggestions: COMMON_ADDITIONAL_DEGREES,
		certificationSuggestions: COMMON_CERTIFICATIONS_LICENSES,
		preferredEmploymentOptions: PREFERRED_EMPLOYMENT_OPTIONS,
		genders: PROFILE_GENDERS,
		values: {
			dateOfBirth: formatDateInput(profile?.date_of_birth),
			gender: profile?.gender ?? '',
			whatsappNumber: profile?.whatsapp_number ?? '',
			domicileRegion: profile?.domicile_region ?? '',
			hasDisability: profile?.has_disability ?? false,
			religion: profile?.religion ?? DEFAULT_PROFILE_RELIGION,
			isExServiceman: profile?.is_ex_serviceman ?? false,
			isGovtServant: profile?.is_govt_servant ?? false,
			highestDegree: profile?.highest_degree ?? '',
			degreeTitle: profile?.degree_title ?? '',
			degreeSpecialization: profile?.degree_specialization ?? '',
			yearsOfExperience: profile?.years_of_experience ?? 0,
			additionalDegrees: profile?.additional_degrees ?? [],
			certificationsLicenses: profile?.certifications_licenses ?? [],
			preferredEmploymentType: profile?.preferred_employment_type ?? ''
		}
	};
};

export const actions: Actions = {
	stage1: async ({ request, locals }) => {
		const session = await locals.auth();
		if (!session?.user?.id) {
			redirect(303, '/login');
		}

		const data = await request.formData();
		const dateOfBirth = String(data.get('date_of_birth') ?? '');
		const gender = String(data.get('gender') ?? '');
		const whatsappNumber = String(data.get('whatsapp_number') ?? '');
		const domicileRegion = String(data.get('domicile_region') ?? '');
		const religion = String(data.get('religion') ?? DEFAULT_PROFILE_RELIGION);
		const hasDisability = parseDisabilityFormValue(data.get('has_disability'));
		const isExServiceman = parseBoolForm(data.get('is_ex_serviceman'));
		const isGovtServant = parseBoolForm(data.get('is_govt_servant'));

		const validated = validateStage1Fields({
			dateOfBirth,
			gender,
			whatsappNumber,
			religion,
			hasDisability,
			domicileRegion,
			requireDomicile: true,
			isExServiceman,
			isGovtServant
		});

		if (!validated.ok) {
			return fail(400, {
				stage: 1,
				dateOfBirth,
				gender,
				whatsappNumber,
				domicileRegion,
				religion,
				hasDisability,
				isExServiceman,
				isGovtServant,
				error: validated.error
			});
		}

		try {
			await updateUserProfile(session.user.id, {
				date_of_birth: validated.data.dateOfBirth,
				gender: validated.data.gender,
				whatsapp_number: validated.data.whatsappNumber,
				domicile_region: validated.data.domicileRegion,
				religion: validated.data.religion,
				has_disability: validated.data.hasDisability,
				is_ex_serviceman: validated.data.isExServiceman,
				is_govt_servant: validated.data.isGovtServant
			});
		} catch (err) {
			console.error('Failed to save onboarding stage 1', err);
			return fail(500, {
				stage: 1,
				dateOfBirth,
				gender,
				whatsappNumber,
				domicileRegion,
				religion,
				hasDisability,
				isExServiceman,
				isGovtServant,
				error: 'We could not save your details right now. Please try again.'
			});
		}

		return { stage: 2, success: true, domicileRegion: validated.data.domicileRegion };
	},

	stage2: async ({ request, locals }) => {
		const session = await locals.auth();
		if (!session?.user?.id) {
			redirect(303, '/login');
		}

		const filterOptions = await getFilterOptions();
		const data = await request.formData();
		const highestDegree = String(data.get('highest_degree') ?? '');
		const degreeTitle = String(data.get('degree_title') ?? '');
		const degreeSpecialization = String(data.get('degree_specialization') ?? '');
		const yearsOfExperience = String(data.get('years_of_experience') ?? '0');
		const additionalDegrees = data.getAll('additional_degree').map(String);
		const certificationsLicenses = data.getAll('certification_license').map(String);
		const preferredEmploymentType = String(data.get('preferred_employment_type') ?? '');

		const validated = validateStage2Fields({
			highestDegree,
			degreeTitle,
			degreeSpecialization,
			allowedEducationLevels: filterOptions.education_levels,
			yearsOfExperience,
			additionalDegrees,
			certificationsLicenses,
			preferredEmploymentType
		});

		if (!validated.ok) {
			return fail(400, {
				stage: 2,
				highestDegree,
				degreeTitle,
				degreeSpecialization,
				yearsOfExperience,
				additionalDegrees,
				certificationsLicenses,
				preferredEmploymentType,
				error: validated.error
			});
		}

		try {
			await updateUserProfile(session.user.id, {
				highest_degree: validated.data.highestDegree,
				degree_title: validated.data.degreeTitle,
				degree_specialization: validated.data.degreeSpecialization,
				years_of_experience: validated.data.yearsOfExperience,
				additional_degrees: validated.data.additionalDegrees,
				certifications_licenses: validated.data.certificationsLicenses,
				preferred_employment_type: validated.data.preferredEmploymentType,
				graduation_date: null
			});
		} catch (err) {
			console.error('Failed to save onboarding stage 2', err);
			return fail(500, {
				stage: 2,
				highestDegree,
				degreeTitle,
				degreeSpecialization,
				yearsOfExperience,
				additionalDegrees,
				certificationsLicenses,
				preferredEmploymentType,
				error: 'We could not save your qualifications right now. Please try again.'
			});
		}

		return { stage: 3, success: true };
	},

	stage3: async ({ request, locals }) => {
		const session = await locals.auth();
		if (!session?.user?.id) {
			redirect(303, '/login');
		}

		const data = await request.formData();
		const keywords = data.getAll('keyword').map(String);
		const consent = data.get('consent') === 'on';

		const validated = validateStage3Fields({ keywords, consent });

		if (!validated.ok) {
			return fail(400, {
				stage: 3,
				keywords,
				error: validated.error
			});
		}

		try {
			await updateUserProfile(session.user.id, { consent_given_at: new Date() });
			await replaceJobInterestKeywords(session.user.id, validated.data.keywords);
		} catch (err) {
			console.error('Failed to save onboarding stage 3', err);
			return fail(500, {
				stage: 3,
				keywords: validated.data.keywords,
				error: 'We could not save your job interests right now. Please try again.'
			});
		}

		return { stage: 3, success: true, completed: true };
	}
};
