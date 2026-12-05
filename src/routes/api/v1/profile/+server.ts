import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { DEFAULT_PROFILE_RELIGION, PROFILE_RELIGIONS } from '$lib/profile-quota';
import { getFilterOptions } from '$lib/server/jobs';
import { resolveAuthenticatedUserId } from '$lib/server/mobile-auth';
import { toMobileProfileDto } from '$lib/server/mobile-job-dto';
import {
	deleteUserAccount,
	getJobInterestKeywords,
	getOnboardingStage,
	getProfileById,
	isProfileComplete,
	PROFILE_GENDERS,
	replaceJobInterestKeywords,
	updateUserProfile,
	validateProfileFields,
	validateStage1Fields,
	validateStage2Fields,
	validateStage3Fields
} from '$lib/server/user-profile';

async function buildProfilePayload(userId: string) {
	const [profile, jobInterests, profileComplete, filterOptions] = await Promise.all([
		getProfileById(userId),
		getJobInterestKeywords(userId),
		isProfileComplete(userId),
		getFilterOptions()
	]);

	if (!profile) return null;

	return {
		profile: toMobileProfileDto(profile),
		jobInterests,
		profileComplete,
		initialStage: getOnboardingStage(profile),
		educationLevels: filterOptions.education_levels,
		genders: PROFILE_GENDERS,
		religions: PROFILE_RELIGIONS
	};
}

export const GET: RequestHandler = async ({ request, locals }) => {
	const userId = await resolveAuthenticatedUserId(request, locals);
	if (!userId) {
		return json({ error: 'Authentication required.' }, { status: 401 });
	}

	try {
		const payload = await buildProfilePayload(userId);
		if (!payload) {
			return json({ error: 'Profile not found.' }, { status: 404 });
		}
		return json(payload);
	} catch (err) {
		console.error('GET /api/v1/profile failed', err);
		return json({ error: 'Could not load profile.' }, { status: 500 });
	}
};

export const PUT: RequestHandler = async ({ request, locals }) => {
	const userId = await resolveAuthenticatedUserId(request, locals);
	if (!userId) {
		return json({ error: 'Authentication required.' }, { status: 401 });
	}

	let body: Record<string, unknown>;
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return json({ error: 'Invalid JSON request body.' }, { status: 400 });
	}

	const stage = typeof body.stage === 'number' ? body.stage : null;
	const dateOfBirth = String(body.date_of_birth ?? '');
	const gender = String(body.gender ?? '');
	const whatsappNumber = String(body.whatsapp_number ?? '');
	const religion = String(body.religion ?? DEFAULT_PROFILE_RELIGION);
	const hasDisability = Boolean(body.has_disability);
	const highestDegree = String(body.highest_degree ?? '');
	const degreeTitle = String(body.degree_title ?? '');
	const degreeSpecialization = String(body.degree_specialization ?? '');
	const consent = Boolean(body.consent);
	const rawKeywords = Array.isArray(body.keywords) ? body.keywords.map(String) : [];

	try {
		if (stage === 1) {
			const validated = validateStage1Fields({
				dateOfBirth,
				gender,
				whatsappNumber,
				religion,
				hasDisability
			});
			if (!validated.ok) return json({ error: validated.error }, { status: 400 });

			await updateUserProfile(userId, {
				date_of_birth: validated.data.dateOfBirth,
				gender: validated.data.gender,
				whatsapp_number: validated.data.whatsappNumber,
				religion: validated.data.religion,
				has_disability: validated.data.hasDisability
			});
		} else if (stage === 2) {
			const filterOptions = await getFilterOptions();
			const validated = validateStage2Fields({
				highestDegree,
				degreeTitle,
				degreeSpecialization,
				allowedEducationLevels: filterOptions.education_levels
			});
			if (!validated.ok) return json({ error: validated.error }, { status: 400 });

			await updateUserProfile(userId, {
				highest_degree: validated.data.highestDegree,
				degree_title: validated.data.degreeTitle,
				degree_specialization: validated.data.degreeSpecialization
			});
		} else if (stage === 3) {
			const validated = validateStage3Fields({
				keywords: rawKeywords,
				consent
			});
			if (!validated.ok) return json({ error: validated.error }, { status: 400 });

			await replaceJobInterestKeywords(userId, validated.data.keywords);
			await updateUserProfile(userId, { consent_given_at: new Date() });
		} else {
			const filterOptions = await getFilterOptions();
			const validated = validateProfileFields({
				dateOfBirth,
				highestDegree,
				degreeTitle,
				degreeSpecialization,
				gender,
				whatsappNumber,
				religion,
				hasDisability,
				consent,
				allowedEducationLevels: filterOptions.education_levels
			});
			if (!validated.ok) return json({ error: validated.error }, { status: 400 });

			const stage3 = validateStage3Fields({
				keywords: rawKeywords,
				consent
			});
			if (!stage3.ok) return json({ error: stage3.error }, { status: 400 });

			await updateUserProfile(userId, {
				date_of_birth: validated.data.dateOfBirth,
				highest_degree: validated.data.highestDegree,
				degree_title: validated.data.degreeTitle,
				degree_specialization: validated.data.degreeSpecialization,
				gender: validated.data.gender,
				whatsapp_number: validated.data.whatsappNumber,
				religion: validated.data.religion,
				has_disability: validated.data.hasDisability,
				consent_given_at: new Date()
			});
			await replaceJobInterestKeywords(userId, stage3.data.keywords);
		}

		const payload = await buildProfilePayload(userId);
		return json(payload);
	} catch (err) {
		console.error('PUT /api/v1/profile failed', err);
		return json({ error: 'Could not update profile.' }, { status: 500 });
	}
};

export const DELETE: RequestHandler = async ({ request, locals }) => {
	const userId = await resolveAuthenticatedUserId(request, locals);
	if (!userId) {
		return json({ error: 'Authentication required.' }, { status: 401 });
	}

	try {
		await deleteUserAccount(userId);
		return json({ ok: true });
	} catch (err) {
		console.error('DELETE /api/v1/profile failed', err);
		return json({ error: 'Could not delete account.' }, { status: 500 });
	}
};
