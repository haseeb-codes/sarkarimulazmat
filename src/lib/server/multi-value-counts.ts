import { query } from '$lib/server/db';

/**
 * Comma-separated string columns on "JobPostings" that need unnest + aggregate.
 * Uses raw `pg` (not Prisma) so filter-option loads skip the Wasm query engine.
 */
export type JobPostingsMultiValueColumn =
	| 'degree_area'
	| 'degrees'
	| 'education_level'
	| 'place_of_posting'
	| 'domicile';

export type MultiValueCount = { label: string; count: number };

type RankOptions = {
	/** Max labels to return (frequency order). Omit for alphabetical distinct list. */
	cap?: number;
	/** Sort A–Z by label instead of by count. */
	alphabetical?: boolean;
};

/**
 * Count distinct comma-split parts per active job (case-insensitive), matching splitMultiValue.
 * Excludes empty tokens, "NA", and "-".
 */
export async function countActiveMultiValueParts(
	column: JobPostingsMultiValueColumn,
	options: RankOptions = {}
): Promise<MultiValueCount[]> {
	const rows = await queryMultiValueParts(column);
	if (options.alphabetical) {
		return rows.sort((a, b) =>
			a.label.localeCompare(b.label, 'en', { sensitivity: 'base', numeric: true })
		);
	}
	const sorted = rows.sort(
		(a, b) => b.count - a.count || a.label.localeCompare(b.label, 'en', { sensitivity: 'base' })
	);
	return options.cap != null ? sorted.slice(0, options.cap) : sorted;
}

/** Frequency-ranked labels only (for filter dropdowns). */
export async function rankActiveMultiValueParts(
	column: JobPostingsMultiValueColumn,
	cap: number
): Promise<string[]> {
	const rows = await countActiveMultiValueParts(column, { cap });
	return rows.map((r) => r.label);
}

/** Alphabetical unique labels (for domicile-style dropdowns). */
export async function distinctActiveMultiValueParts(
	column: JobPostingsMultiValueColumn
): Promise<string[]> {
	const rows = await countActiveMultiValueParts(column, { alphabetical: true });
	return rows.map((r) => r.label);
}

/**
 * Static SQL per allowlisted column — never interpolate user input into SQL.
 * DISTINCT ON (slug, lower(part)) mirrors per-job dedupe in splitMultiValue.
 */
async function queryMultiValueParts(
	column: JobPostingsMultiValueColumn
): Promise<MultiValueCount[]> {
	const sql = `
		SELECT MIN(part) AS label, COUNT(*)::int AS count
		FROM (
			SELECT DISTINCT ON (j.slug, lower(btrim(tok.token)))
				j.slug, btrim(tok.token) AS part
			FROM "JobPostings" j
			CROSS JOIN LATERAL unnest(string_to_array(j.${column}, ',')) AS tok(token)
			WHERE j.is_active = 1
				AND j.${column} IS NOT NULL
				AND btrim(tok.token) <> ''
				AND upper(btrim(tok.token)) <> 'NA'
				AND btrim(tok.token) <> '-'
			ORDER BY j.slug, lower(btrim(tok.token)), btrim(tok.token)
		) split
		GROUP BY lower(part)
	`;
	// column is a closed union of allowlisted identifiers — safe to interpolate.
	return query<MultiValueCount>(sql);
}
