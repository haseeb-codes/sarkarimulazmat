import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { createMobileAccessToken, verifyGoogleIdToken } from '$lib/server/mobile-auth';
import { toMobileProfileDto } from '$lib/server/mobile-job-dto';
import {
	ensureUserProfile,
	getJobInterestKeywords,
	getOnboardingStage,
	isProfileComplete,
	linkVisitorToUser
} from '$lib/server/user-profile';

export const POST: RequestHandler = async ({ request, locals }) => {
	let body: { idToken?: unknown };
	try {
		body = (await request.json()) as { idToken?: unknown };
	} catch {
		return json({ error: 'Invalid JSON request body.' }, { status: 400 });
	}

	const idToken = typeof body.idToken === 'string' ? body.idToken : '';
	const verified = await verifyGoogleIdToken(idToken);
	if (!verified.ok) {
		return json({ error: verified.error }, { status: 401 });
	}

	try {
		const profile = await ensureUserProfile({
			googleSub: verified.profile.sub,
			email: verified.profile.email,
			name: verified.profile.name,
			image: verified.profile.image
		});

		const token = createMobileAccessToken(profile.id);
		if (!token) {
			return json({ error: 'Server auth is not configured.' }, { status: 500 });
		}

		if (locals.visitorId) {
			await linkVisitorToUser(locals.visitorId, profile.id).catch((err) => {
				console.error('Failed to link visitor on mobile login', err);
			});
		}

		const [jobInterests, profileComplete] = await Promise.all([
			getJobInterestKeywords(profile.id),
			isProfileComplete(profile.id)
		]);

		return json({
			token,
			profile: toMobileProfileDto(profile),
			jobInterests,
			profileComplete,
			initialStage: getOnboardingStage(profile)
		});
	} catch (err) {
		console.error('POST /api/v1/auth/google failed', err);
		return json({ error: 'Could not complete sign in.' }, { status: 500 });
	}
};
