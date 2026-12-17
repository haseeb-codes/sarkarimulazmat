import { query } from '$lib/server/db';

export type SearchCapabilities = {
	hasSearchTsv: boolean;
	hasAgeRelaxationYears: boolean;
	hasPgTrgm: boolean;
};

export const DEFAULT_SEARCH_CAPABILITIES: SearchCapabilities = {
	hasSearchTsv: false,
	hasAgeRelaxationYears: false,
	hasPgTrgm: false
};

const CAPABILITIES_TTL_MS = 10 * 60 * 1000;

let cached: { value: SearchCapabilities; expiresAt: number } | null = null;

/**
 * Probe Postgres catalog once per isolate TTL to detect whether
 * `prisma/job-postings-search-migration.sql` has been applied.
 * Falls back safely to all-false so deployments never fail before migration.
 */
export async function getSearchCapabilities(): Promise<SearchCapabilities> {
	const now = Date.now();
	if (cached && cached.expiresAt > now) {
		return cached.value;
	}

	try {
		const rows = await query<{
			has_search_tsv: boolean;
			has_age_relaxation_years: boolean;
			has_pg_trgm: boolean;
		}>(
			`SELECT
				EXISTS (
					SELECT 1
					FROM pg_attribute
					WHERE attrelid = '"JobPostings"'::regclass
						AND attname = 'search_tsv'
						AND NOT attisdropped
				) AS has_search_tsv,
				EXISTS (
					SELECT 1
					FROM pg_attribute
					WHERE attrelid = '"JobPostings"'::regclass
						AND attname = 'age_relaxation_years'
						AND NOT attisdropped
				) AS has_age_relaxation_years,
				EXISTS (
					SELECT 1
					FROM pg_extension
					WHERE extname = 'pg_trgm'
				) AS has_pg_trgm`
		);

		const row = rows[0];
		const value: SearchCapabilities = {
			hasSearchTsv: Boolean(row?.has_search_tsv),
			hasAgeRelaxationYears: Boolean(row?.has_age_relaxation_years),
			hasPgTrgm: Boolean(row?.has_pg_trgm)
		};
		cached = { value, expiresAt: now + CAPABILITIES_TTL_MS };
		return value;
	} catch (err) {
		console.warn('Could not probe Postgres search capabilities; using fallback SQL.', err);
		cached = { value: DEFAULT_SEARCH_CAPABILITIES, expiresAt: now + 60 * 1000 };
		return DEFAULT_SEARCH_CAPABILITIES;
	}
}
