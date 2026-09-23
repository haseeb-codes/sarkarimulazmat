import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { countJobs, parseJobFilters } from '$lib/server/jobs';
import { applyPersonalizedFilters } from '$lib/server/personalized-jobs';

export const GET: RequestHandler = async ({ url, locals }) => {
	try {
		const parsed = parseJobFilters(url);
		const filters = parsed.personalized
			? await applyPersonalizedFilters(parsed, (await locals.auth())?.user?.id)
			: parsed;
		const total = await countJobs(filters);
		return json({ total });
	} catch (err) {
		console.error('GET /api/jobs/count failed', err);
		error(500, 'Could not load job count');
	}
};
