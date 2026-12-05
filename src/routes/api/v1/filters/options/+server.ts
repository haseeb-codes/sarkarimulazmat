import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { DOMICILE_REGIONS } from '$lib/domicile-regions';
import { JOB_PORTALS } from '$lib/job-portals';
import { getTopTagCounts } from '$lib/server/job-category-jobs';
import {
	getClosingOnDates,
	getFilterOptions,
	getPortalJobCounts,
	getPostedOnDates
} from '$lib/server/jobs';

export const GET: RequestHandler = async () => {
	try {
		const [options, closingOnDates, postedOnDates, portalCounts, topTags] = await Promise.all([
			getFilterOptions(),
			getClosingOnDates(),
			getPostedOnDates(),
			getPortalJobCounts(),
			getTopTagCounts()
		]);

		const countsByPortal = new Map(portalCounts.map((p) => [p.label, p.count]));
		const portals = JOB_PORTALS.map((portal) => ({
			label: portal.label,
			shortLabel: portal.shortLabel,
			slug: portal.slug,
			website: portal.website,
			logoSrc: portal.logoSrc,
			count: countsByPortal.get(portal.label) ?? 0
		}));

		return json({
			options,
			closingOnDates,
			postedOnDates,
			portals,
			domicileRegions: DOMICILE_REGIONS.map((r) => ({ key: r.key, label: r.label })),
			topTags
		});
	} catch (err) {
		console.error('GET /api/v1/filters/options failed', err);
		return json({ error: 'Could not load filter options' }, { status: 500 });
	}
};
