import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { listJobs, parseJobFilters } from '$lib/server/jobs';
import { applyPersonalizedFilters } from '$lib/server/personalized-jobs';

export const GET: RequestHandler = async ({ url, locals }) => {
	try {
		const parsed = parseJobFilters(url);
		// Auth + profile lookup only when personalized browse is on — saves Worker CPU
		// on the common infinite-scroll path that was hitting Error 1102.
		const filters = parsed.personalized
			? await applyPersonalizedFilters(parsed, (await locals.auth())?.user?.id)
			: parsed;
		const knownTotalRaw = url.searchParams.get('knownTotal');
		const knownTotalParsed = knownTotalRaw != null ? Number(knownTotalRaw) : NaN;
		const knownTotal =
			Number.isFinite(knownTotalParsed) && knownTotalParsed >= 0
				? Math.floor(knownTotalParsed)
				: undefined;

		const result = await listJobs(filters, { knownTotal });
		return json({
			jobs: result.jobs,
			total: result.total,
			page: result.page,
			pageSize: result.pageSize,
			totalPages: result.totalPages
		});
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		console.error('GET /api/jobs failed', err);
		return json({ error: 'Could not load jobs', detail: message }, { status: 500 });
	}
};
