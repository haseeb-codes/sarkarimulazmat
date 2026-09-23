import type { PageServerLoad } from './$types';
import { getJobCategoryTags } from '$lib/job-category-pages';
import { getTagCountsBySlugs } from '$lib/server/job-category-jobs';

export const load: PageServerLoad = async () => {
	const tags = getJobCategoryTags();
	const countsBySlug = await getTagCountsBySlugs(tags.map((tag) => tag.slug));

	return {
		tags: tags.map((tag) => ({
			...tag,
			count: countsBySlug[tag.slug] ?? 0
		}))
	};
};
