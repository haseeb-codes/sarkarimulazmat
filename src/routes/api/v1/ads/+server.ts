import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { listAds, parseAdListParams } from '$lib/server/ads';

export const GET: RequestHandler = async ({ url }) => {
	try {
		const params = parseAdListParams(url);
		const result = await listAds(params);
		return json(result);
	} catch (err) {
		console.error('GET /api/v1/ads failed', err);
		return json({ error: 'Could not load job advertisements' }, { status: 500 });
	}
};
