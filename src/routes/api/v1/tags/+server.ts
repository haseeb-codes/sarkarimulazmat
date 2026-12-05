import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getJobCategoryTags } from '$lib/job-category-pages';
import { getTagCountsBySlugs } from '$lib/server/job-category-jobs';

export const GET: RequestHandler = async () => {
	try {
		const tags = getJobCategoryTags();
		const countsBySlug = await getTagCountsBySlugs(tags.map((t) => t.slug));

		return json({
			tags: tags.map((tag) => ({
				slug: tag.slug,
				label: tag.label,
				count: countsBySlug[tag.slug] ?? 0
			}))
		});
	} catch (err) {
		console.error('GET /api/v1/tags failed', err);
		return json({ error: 'Could not load tags' }, { status: 500 });
	}
};
