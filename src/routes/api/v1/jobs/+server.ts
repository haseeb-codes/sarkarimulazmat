import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { listJobs, parseJobFilters } from '$lib/server/jobs';
import { applyPersonalizedFilters } from '$lib/server/personalized-jobs';
import { resolveAuthenticatedUserId } from '$lib/server/mobile-auth';

export const GET: RequestHandler = async ({ url, request, locals }) => {
	try {
		const parsed = parseJobFilters(url);
		const userId = parsed.personalized
			? await resolveAuthenticatedUserId(request, locals)
			: null;
		const filters = parsed.personalized
			? await applyPersonalizedFilters(parsed, userId)
			: parsed;

		const knownTotalRaw = url.searchParams.get('knownTotal');
		const knownTotalParsed = knownTotalRaw != null ? Number(knownTotalRaw) : NaN;
		const knownTotal =
			Number.isFinite(knownTotalParsed) && knownTotalParsed >= 0
				? Math.floor(knownTotalParsed)
				: undefined;

		const result = await listJobs(filters, undefined, { knownTotal });
		return json({
			jobs: result.jobs,
			total: result.total,
			page: result.page,
			pageSize: result.pageSize,
			totalPages: result.totalPages,
			personalizedActive: Boolean(filters.personalized)
		});
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		console.error('GET /api/v1/jobs failed', err);
		return json({ error: 'Could not load jobs', detail: message }, { status: 500 });
	}
};
