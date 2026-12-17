import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { DEGREE_SPECIALIZATIONS } from '$lib/degree-specializations';
import { PORTAL_OPTIONS } from '$lib/filter-static-options';
import { query } from '$lib/server/db';
import { withEdgeCache } from '$lib/server/edge-cache';
import { getSearchCapabilities } from '$lib/server/search-capabilities';
import { escapeLike } from '$lib/server/sql';

export type SearchSuggestKind = 'trending' | 'title' | 'degree' | 'department' | 'portal';

export type SearchSuggestItem = {
	label: string;
	kind: SearchSuggestKind;
	query: string;
	count?: number;
};

const FALLBACK_TRENDING: string[] = [
	'Lecturer',
	'Computer Science',
	'Nursing',
	'BPS-17',
	'PPSC',
	'Clerk',
	'Data Entry',
	'MBBS'
];

const SUGGEST_CACHE_TTL_MS = 5 * 60 * 1000;
const TRENDING_CACHE_TTL_MS = 10 * 60 * 1000;
const SUGGEST_CACHE_MAX = 64;

const suggestCache = new Map<string, { items: SearchSuggestItem[]; expiresAt: number }>();

function cacheGet(key: string): SearchSuggestItem[] | null {
	const entry = suggestCache.get(key);
	if (!entry) return null;
	if (entry.expiresAt <= Date.now()) {
		suggestCache.delete(key);
		return null;
	}
	return entry.items;
}

function cacheSet(key: string, items: SearchSuggestItem[], ttlMs: number): void {
	suggestCache.delete(key);
	suggestCache.set(key, { items, expiresAt: Date.now() + ttlMs });
	while (suggestCache.size > SUGGEST_CACHE_MAX) {
		const oldest = suggestCache.keys().next().value;
		if (oldest === undefined) break;
		suggestCache.delete(oldest);
	}
}

async function loadTrendingSuggestions(): Promise<SearchSuggestItem[]> {
	const cached = cacheGet('__trending__');
	if (cached) return cached;

	const items = await withEdgeCache('search-suggest:trending:v1', async () => {
		const rows = await query<{ q: string; hits: number }>(
			`SELECT MIN(BTRIM(filters->>'q')) AS q, COUNT(*)::int AS hits
			 FROM search_logs
			 WHERE created_at >= NOW() - INTERVAL '30 days'
			   AND result_count > 0
			   AND filters ? 'q'
			   AND LENGTH(BTRIM(COALESCE(filters->>'q', ''))) BETWEEN 2 AND 40
			 GROUP BY LOWER(BTRIM(filters->>'q'))
			 ORDER BY hits DESC
			 LIMIT 8`
		).catch(() => [] as { q: string; hits: number }[]);

		const seen = new Set<string>();
		const result: SearchSuggestItem[] = [];

		for (const row of rows) {
			const label = row.q?.trim();
			if (!label) continue;
			const key = label.toLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			result.push({ label, kind: 'trending', query: label });
		}

		for (const fallback of FALLBACK_TRENDING) {
			if (result.length >= 8) break;
			const key = fallback.toLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			result.push({ label: fallback, kind: 'trending', query: fallback });
		}

		return result.slice(0, 8);
	});

	cacheSet('__trending__', items, TRENDING_CACHE_TTL_MS);
	return items;
}

function matchInMemoryList(
	list: readonly string[],
	needle: string,
	kind: SearchSuggestKind,
	limit: number
): SearchSuggestItem[] {
	const lower = needle.toLowerCase();
	const prefix: string[] = [];
	const contains: string[] = [];

	for (const entry of list) {
		const k = entry.toLowerCase();
		if (k.startsWith(lower)) prefix.push(entry);
		else if (k.includes(lower)) contains.push(entry);
	}

	return [...prefix, ...contains].slice(0, limit).map((label) => ({
		label,
		kind,
		query: label
	}));
}

async function loadQuerySuggestions(rawQ: string): Promise<SearchSuggestItem[]> {
	const key = rawQ.toLowerCase();
	const cached = cacheGet(key);
	if (cached) return cached;

	const items = await withEdgeCache(`search-suggest:q:${key}`, async () => {
		const escaped = escapeLike(rawQ);
		const prefixPat = `${escaped}%`;
		const containsPat = `%${escaped}%`;

		const portalMatches = matchInMemoryList(PORTAL_OPTIONS, rawQ, 'portal', 2);
		const degreeMatches = matchInMemoryList(DEGREE_SPECIALIZATIONS, rawQ, 'degree', 3);

		let [titleRows, deptRows] = await Promise.all([
			query<{ label: string; count: number }>(
				`SELECT MIN(BTRIM(title)) AS label, COUNT(*)::int AS count
				 FROM "JobPostings"
				 WHERE is_active = 1
				   AND title IS NOT NULL
				   AND (last_date_to_apply IS NULL OR last_date_to_apply >= CURRENT_DATE)
				   AND title ILIKE $1 ESCAPE '\\'
				 GROUP BY LOWER(BTRIM(title))
				 ORDER BY
				   CASE WHEN MIN(BTRIM(title)) ILIKE $2 ESCAPE '\\' THEN 0 ELSE 1 END,
				   count DESC
				 LIMIT 5`,
				[containsPat, prefixPat]
			).catch(() => [] as { label: string; count: number }[]),
			query<{ label: string; count: number }>(
				`SELECT MIN(BTRIM(department)) AS label, COUNT(*)::int AS count
				 FROM "JobPostings"
				 WHERE is_active = 1
				   AND department IS NOT NULL
				   AND (last_date_to_apply IS NULL OR last_date_to_apply >= CURRENT_DATE)
				   AND department ILIKE $1 ESCAPE '\\'
				 GROUP BY LOWER(BTRIM(department))
				 ORDER BY
				   CASE WHEN MIN(BTRIM(department)) ILIKE $2 ESCAPE '\\' THEN 0 ELSE 1 END,
				   count DESC
				 LIMIT 3`,
				[containsPat, prefixPat]
			).catch(() => [] as { label: string; count: number }[])
		]);

		// Typo-tolerant trigram autocomplete fallback when exact prefix/contains yields 0 titles
		if (titleRows.length === 0 && rawQ.length >= 4) {
			const caps = await getSearchCapabilities();
			if (caps.hasPgTrgm) {
				titleRows = await query<{ label: string; count: number }>(
					`SELECT MIN(BTRIM(title)) AS label, COUNT(*)::int AS count
					 FROM "JobPostings"
					 WHERE is_active = 1
					   AND title IS NOT NULL
					   AND (last_date_to_apply IS NULL OR last_date_to_apply >= CURRENT_DATE)
					   AND word_similarity($1, title) >= 0.42
					 GROUP BY LOWER(BTRIM(title))
					 ORDER BY MAX(word_similarity($1, title)) DESC, count DESC
					 LIMIT 5`,
					[rawQ]
				).catch(() => [] as { label: string; count: number }[]);
			}
		}

		const seen = new Set<string>();
		const combined: SearchSuggestItem[] = [];
		const pushUnique = (item: SearchSuggestItem) => {
			const k = `${item.kind}:${item.label.toLowerCase()}`;
			if (seen.has(k)) return;
			seen.add(k);
			combined.push(item);
		};

		for (const row of titleRows) {
			if (row.label) {
				pushUnique({ label: row.label, kind: 'title', query: row.label, count: row.count });
			}
		}
		for (const item of degreeMatches) pushUnique(item);
		for (const item of portalMatches) pushUnique(item);
		for (const row of deptRows) {
			if (row.label) {
				pushUnique({ label: row.label, kind: 'department', query: row.label, count: row.count });
			}
		}

		return combined.slice(0, 10);
	});

	cacheSet(key, items, SUGGEST_CACHE_TTL_MS);
	return items;
}

export const GET: RequestHandler = async ({ url }) => {
	const rawQ = url.searchParams.get('q')?.trim().slice(0, 60) ?? '';
	const items =
		rawQ.length < 2 ? await loadTrendingSuggestions() : await loadQuerySuggestions(rawQ);

	return json(
		{ q: rawQ, items },
		{
			headers: {
				'cache-control': 'public, max-age=120, stale-while-revalidate=300'
			}
		}
	);
};
