import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getJobById, getJobBySlug } from '$lib/server/jobs';
import { toDetailJobDto } from '$lib/server/mobile-job-dto';

export const GET: RequestHandler = async ({ params }) => {
	const slug = params.slug?.trim();
	if (!slug) {
		return json({ error: 'Job not found' }, { status: 404 });
	}

	try {
		const job = await getJobBySlug(slug);
		if (job) {
			return json({ job: toDetailJobDto(job) });
		}

		const id = Number(slug);
		if (Number.isInteger(id) && id >= 1) {
			const byId = await getJobById(id);
			if (byId) {
				return json({ job: toDetailJobDto(byId) });
			}
		}

		return json({ error: 'Job not found' }, { status: 404 });
	} catch (err) {
		console.error('GET /api/v1/jobs/[slug] failed', err);
		return json({ error: 'Could not load job details' }, { status: 500 });
	}
};
