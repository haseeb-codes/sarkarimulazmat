import { query } from '$lib/server/db';
import { withEdgeCache } from '$lib/server/edge-cache';
import { adDetailHref } from '$lib/ads-utils';
import { JOB_CATEGORY_PAGES, JOB_CATEGORY_SLUGS } from '$lib/job-category-pages';
import { jobDetailHref } from '$lib/jobs-utils';
import { ident } from '$lib/server/sql';
import type { RequestHandler } from './$types';

const SITEMAP_TTL_MS = 30 * 60 * 1000;
let sitemapCache: { origin: string; body: string; expiresAt: number } | null = null;

function xmlResponse(body: string): Response {
	return new Response(body, {
		headers: {
			'Content-Type': 'application/xml',
			'Cache-Control': 'public, max-age=3600'
		}
	});
}

export const GET: RequestHandler = async ({ url }) => {
	const now = Date.now();
	if (sitemapCache && sitemapCache.origin === url.origin && sitemapCache.expiresAt > now) {
		return xmlResponse(sitemapCache.body);
	}

	const body = await withEdgeCache(`sitemap:${url.origin}`, () => buildSitemap(url.origin));
	sitemapCache = { origin: url.origin, body, expiresAt: now + SITEMAP_TTL_MS };
	return xmlResponse(body);
};

async function buildSitemap(base: string): Promise<string> {
	const startOfToday = new Date();
	startOfToday.setUTCHours(0, 0, 0, 0);

	const [activeJobs, activeAds, categories] = await Promise.all([
		query<{ slug: string; file_creation_date: Date | null }>(
			`SELECT ${ident('slug')}, ${ident('file_creation_date')}
			 FROM "JobPostings"
			 WHERE ${ident('is_active')} = 1
			   AND (${ident('last_date_to_apply')} IS NULL OR ${ident('last_date_to_apply')} >= $1::date)
			 ORDER BY ${ident('row_id')} DESC
			 LIMIT 5000`,
			[startOfToday]
		),
		query<{ ad_slug: string; file_creation_date: Date | null }>(
			`SELECT ${ident('ad_slug')}, ${ident('file_creation_date')}
			 FROM "Ads"
			 WHERE ${ident('is_active')} = 1
			 ORDER BY ${ident('file_creation_date')} DESC NULLS LAST
			 LIMIT 5000`
		),
		query<{ slug: string; updated_at: Date }>(
			`SELECT slug, updated_at FROM category_pages WHERE is_indexed = TRUE`
		).catch(() => [] as { slug: string; updated_at: Date }[])
	]);

	const today = new Date().toISOString().slice(0, 10);

	const urls = [
		{ loc: `${base}/`, priority: '1.0', lastmod: undefined as string | undefined },
		{ loc: `${base}/about`, lastmod: today, priority: '0.8' },
		{ loc: `${base}/contact`, lastmod: today, priority: '0.8' },
		{ loc: `${base}/tags`, lastmod: today, priority: '0.9' },
		{ loc: `${base}/ads`, lastmod: today, priority: '0.9' },
		...JOB_CATEGORY_PAGES.map((c) => ({
			loc: `${base}/${c.slug}`,
			lastmod: today,
			priority: '0.9'
		})),
		...categories
			.filter((c) => !JOB_CATEGORY_SLUGS.has(c.slug))
			.map((c) => ({
				loc: `${base}/${c.slug}`,
				lastmod: c.updated_at.toISOString().slice(0, 10),
				priority: '0.9'
			})),
		...activeJobs.map((j) => ({
			loc: `${base}${jobDetailHref(j.slug)}`,
			lastmod: j.file_creation_date
				? new Date(j.file_creation_date).toISOString().slice(0, 10)
				: undefined,
			priority: '0.8'
		})),
		...activeAds.map((ad) => ({
			loc: `${base}${adDetailHref(ad.ad_slug)}`,
			lastmod: ad.file_creation_date
				? new Date(ad.file_creation_date).toISOString().slice(0, 10)
				: undefined,
			priority: '0.8'
		}))
	];

	return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls
	.map(
		(u) => `  <url>
    <loc>${u.loc}</loc>${u.lastmod ? `\n    <lastmod>${u.lastmod}</lastmod>` : ''}
    <priority>${u.priority}</priority>
  </url>`
	)
	.join('\n')}
</urlset>`;
};
