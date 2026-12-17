import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { DEGREE_SPECIALIZATIONS } from '$lib/degree-specializations';
import { execute, transaction } from '$lib/server/db';
import { getFilterOptions } from '$lib/server/jobs';
import {
	getJobInterestKeywords,
	getProfileById,
	isProfileComplete,
	parseJobInterestKeywords,
	PROFILE_GENDERS,
	replaceJobInterestKeywords,
	updateUserProfile,
	validateProfileFields
} from '$lib/server/user-profile';
import { DEFAULT_PROFILE_RELIGION, parseDisabilityFormValue } from '$lib/profile-quota';
import {
	COMMON_ADDITIONAL_DEGREES,
	COMMON_CERTIFICATIONS_LICENSES,
	PREFERRED_EMPLOYMENT_OPTIONS,
	PROFILE_DOMICILE_OPTIONS,
	PROFILE_EDUCATION_LEVELS
} from '$lib/profile-options';

function formValues(fields: {
	dateOfBirth: string;
	highestDegree: string;
	degreeTitle: string;
	degreeSpecialization: string;
	gender: string;
	whatsappNumber: string;
	domicileRegion: string;
	yearsOfExperience: string;
	additionalDegrees: string[];
	certificationsLicenses: string[];
	isExServiceman: boolean;
	isGovtServant: boolean;
	preferredEmploymentType: string;
	religion: string;
	hasDisability: boolean;
}) {
	return fields;
}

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

	const profile = await getProfileById(session.user.id);
	if (!profile || !(await isProfileComplete(session.user.id))) {
		redirect(303, '/onboarding');
	}

	const jobInterests = await getJobInterestKeywords(session.user.id);

	// Preserve any legacy `highest_degree` label so existing users see their saved option selected.
	const canonicalValues = new Set(PROFILE_EDUCATION_LEVELS.map((item) => item.value));
	const educationLevels =
		profile.highest_degree && !canonicalValues.has(profile.highest_degree)
			? [
					{ level: -1, value: profile.highest_degree, label: profile.highest_degree },
					...PROFILE_EDUCATION_LEVELS
				]
			: PROFILE_EDUCATION_LEVELS;

	return {
		profile,
		jobInterests,
		educationLevels,
		domicileOptions: PROFILE_DOMICILE_OPTIONS,
		specializations: DEGREE_SPECIALIZATIONS,
		additionalDegreeSuggestions: COMMON_ADDITIONAL_DEGREES,
		certificationSuggestions: COMMON_CERTIFICATIONS_LICENSES,
		preferredEmploymentOptions: PREFERRED_EMPLOYMENT_OPTIONS,
		genders: PROFILE_GENDERS,
		values: {
			dateOfBirth: formatDateInput(profile.date_of_birth),
			highestDegree: profile.highest_degree ?? '',
			degreeTitle: profile.degree_title ?? '',
			degreeSpecialization: profile.degree_specialization ?? '',
			gender: profile.gender ?? '',
			whatsappNumber: profile.whatsapp_number ?? '',
			domicileRegion: profile.domicile_region ?? '',
			yearsOfExperience: String(profile.years_of_experience ?? 0),
			additionalDegrees: profile.additional_degrees ?? [],
			certificationsLicenses: profile.certifications_licenses ?? [],
			isExServiceman: profile.is_ex_serviceman ?? false,
			isGovtServant: profile.is_govt_servant ?? false,
			preferredEmploymentType: profile.preferred_employment_type ?? '',
			hasDisability: profile.has_disability,
			religion: profile.religion ?? DEFAULT_PROFILE_RELIGION
		}
	};
};

export const actions: Actions = {
	update: async ({ request, locals }) => {
		const session = await locals.auth();
		if (!session?.user?.id) {
			redirect(303, '/login');
		}

		const filterOptions = await getFilterOptions();
		const data = await request.formData();
		const dateOfBirth = String(data.get('date_of_birth') ?? '');
		const highestDegree = String(data.get('highest_degree') ?? '');
		const degreeTitle = String(data.get('degree_title') ?? '');
		const degreeSpecialization = String(data.get('degree_specialization') ?? '');
		const gender = String(data.get('gender') ?? '');
		const whatsappNumber = String(data.get('whatsapp_number') ?? '');
		const domicileRegion = String(data.get('domicile_region') ?? '');
		const yearsOfExperience = String(data.get('years_of_experience') ?? '0');
		const additionalDegrees = data.getAll('additional_degree').map(String);
		const certificationsLicenses = data.getAll('certification_license').map(String);
		const isExServiceman = parseBoolForm(data.get('is_ex_serviceman'));
		const isGovtServant = parseBoolForm(data.get('is_govt_servant'));
		const preferredEmploymentType = String(data.get('preferred_employment_type') ?? '');
		const religion = String(data.get('religion') ?? DEFAULT_PROFILE_RELIGION);
		const hasDisability = parseDisabilityFormValue(data.get('has_disability'));
		const consent = data.get('consent') === 'on';
		const rawKeywords = data.getAll('keyword').map(String);
		const keywords = parseJobInterestKeywords(rawKeywords);
		const values = formValues({
			dateOfBirth,
			highestDegree,
			degreeTitle,
			degreeSpecialization,
			gender,
			whatsappNumber,
			domicileRegion,
			yearsOfExperience,
			additionalDegrees,
			certificationsLicenses,
			isExServiceman,
			isGovtServant,
			preferredEmploymentType,
			religion,
			hasDisability
		});

		if (keywords.length === 0) {
			return fail(400, {
				...values,
				keywords: rawKeywords,
				error: 'Please add at least one job interest keyword.'
			});
		}

		const validated = validateProfileFields({
			dateOfBirth,
			highestDegree,
			degreeTitle,
			degreeSpecialization,
			gender,
			whatsappNumber,
			religion,
			hasDisability,
			domicileRegion,
			yearsOfExperience,
			additionalDegrees,
			certificationsLicenses,
			isExServiceman,
			isGovtServant,
			preferredEmploymentType,
			consent,
			allowedEducationLevels: filterOptions.education_levels
		});

		if (!validated.ok) {
			return fail(400, { ...values, keywords, error: validated.error });
		}

		try {
			await updateUserProfile(session.user.id, {
				date_of_birth: validated.data.dateOfBirth,
				highest_degree: validated.data.highestDegree,
				degree_title: validated.data.degreeTitle,
				degree_specialization: validated.data.degreeSpecialization,
				graduation_date: null,
				gender: validated.data.gender,
				whatsapp_number: validated.data.whatsappNumber,
				domicile_region: validated.data.domicileRegion,
				years_of_experience: validated.data.yearsOfExperience,
				additional_degrees: validated.data.additionalDegrees,
				certifications_licenses: validated.data.certificationsLicenses,
				is_ex_serviceman: validated.data.isExServiceman,
				is_govt_servant: validated.data.isGovtServant,
				preferred_employment_type: validated.data.preferredEmploymentType,
				religion: validated.data.religion,
				has_disability: validated.data.hasDisability,
				consent_given_at: new Date()
			});
			await replaceJobInterestKeywords(session.user.id, keywords);
		} catch (err) {
			console.error('Failed to update user profile', err);
			return fail(500, {
				...values,
				keywords,
				error: 'We could not update your profile right now. Please try again.'
			});
		}

		return {
			success: true,
			...values,
			domicileRegion: validated.data.domicileRegion ?? '',
			additionalDegrees: validated.data.additionalDegrees,
			certificationsLicenses: validated.data.certificationsLicenses,
			keywords
		};
	},
	delete: async ({ locals }) => {
		const session = await locals.auth();
		if (!session?.user?.id) {
			redirect(303, '/login');
		}

		const userId = session.user.id;

		try {
			await transaction(async () => {
				await execute(`DELETE FROM saved_searches WHERE user_id = $1`, [userId]);
				await execute(`UPDATE search_logs SET user_id = NULL WHERE user_id = $1`, [userId]);
				await execute(`UPDATE visitors SET user_id = NULL WHERE user_id = $1`, [userId]);
				await execute(`DELETE FROM user_profiles WHERE id = $1`, [userId]);
			});
		} catch (err) {
			console.error('Failed to delete user profile', err);
			return fail(500, {
				error: 'We could not delete your profile right now. Please try again.'
			});
		}

		redirect(303, '/auth/signout?callbackUrl=/login');
	}
};
