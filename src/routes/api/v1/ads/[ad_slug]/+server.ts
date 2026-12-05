import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getJobAdKind, getJobAdUrl } from '$lib/jobs-utils';
import { getAdBySlug, listJobsForAd } from '$lib/server/ads';

export const GET: RequestHandler = async ({ params }) => {
	const adSlug = params.ad_slug?.trim();
	if (!adSlug) {
		return json({ error: 'Advertisement not found' }, { status: 404 });
	}

	try {
		const ad = await getAdBySlug(adSlug);
		if (!ad) {
			return json({ error: 'Advertisement not found' }, { status: 404 });
		}

		const { jobs, total } = await listJobsForAd(ad);
		return json({
			ad: {
				...ad,
				ad_url: getJobAdUrl(ad.cloudflare_file_path),
				ad_kind: getJobAdKind(ad.cloudflare_file_path)
			},
			jobs,
			total
		});
	} catch (err) {
		console.error('GET /api/v1/ads/[ad_slug] failed', err);
		return json({ error: 'Could not load advertisement details' }, { status: 500 });
	}
};
