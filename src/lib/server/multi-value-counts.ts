import db from '$lib/server/db';

/**
 * Comma-separated string columns on "JobPostings" that need unnest + aggregate.
 * Prisma cannot split multi-value strings in groupBy — use these helpers instead of
 * findMany + JS frequencyRank (Worker CPU / Error 1102).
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
 * Static SQL per column — never interpolate column names into `$queryRaw`.
 * DISTINCT ON (slug, lower(part)) mirrors per-job dedupe in splitMultiValue.
 */
async function queryMultiValueParts(
	column: JobPostingsMultiValueColumn
): Promise<MultiValueCount[]> {
	switch (column) {
		case 'degree_area':
			return db.$queryRaw<MultiValueCount[]>`
				SELECT MIN(part) AS label, COUNT(*)::int AS count
				FROM (
					SELECT DISTINCT ON (j.slug, lower(btrim(tok.token)))
						j.slug, btrim(tok.token) AS part
					FROM "JobPostings" j
					CROSS JOIN LATERAL unnest(string_to_array(j.degree_area, ',')) AS tok(token)
					WHERE j.is_active = 1
						AND j.degree_area IS NOT NULL
						AND btrim(tok.token) <> ''
						AND upper(btrim(tok.token)) <> 'NA'
						AND btrim(tok.token) <> '-'
					ORDER BY j.slug, lower(btrim(tok.token)), btrim(tok.token)
				) split
				GROUP BY lower(part)
			`;
		case 'degrees':
			return db.$queryRaw<MultiValueCount[]>`
				SELECT MIN(part) AS label, COUNT(*)::int AS count
				FROM (
					SELECT DISTINCT ON (j.slug, lower(btrim(tok.token)))
						j.slug, btrim(tok.token) AS part
					FROM "JobPostings" j
					CROSS JOIN LATERAL unnest(string_to_array(j.degrees, ',')) AS tok(token)
					WHERE j.is_active = 1
						AND j.degrees IS NOT NULL
						AND btrim(tok.token) <> ''
						AND upper(btrim(tok.token)) <> 'NA'
						AND btrim(tok.token) <> '-'
					ORDER BY j.slug, lower(btrim(tok.token)), btrim(tok.token)
				) split
				GROUP BY lower(part)
			`;
		case 'education_level':
			return db.$queryRaw<MultiValueCount[]>`
				SELECT MIN(part) AS label, COUNT(*)::int AS count
				FROM (
					SELECT DISTINCT ON (j.slug, lower(btrim(tok.token)))
						j.slug, btrim(tok.token) AS part
					FROM "JobPostings" j
					CROSS JOIN LATERAL unnest(string_to_array(j.education_level, ',')) AS tok(token)
					WHERE j.is_active = 1
						AND j.education_level IS NOT NULL
						AND btrim(tok.token) <> ''
						AND upper(btrim(tok.token)) <> 'NA'
						AND btrim(tok.token) <> '-'
					ORDER BY j.slug, lower(btrim(tok.token)), btrim(tok.token)
				) split
				GROUP BY lower(part)
			`;
		case 'place_of_posting':
			return db.$queryRaw<MultiValueCount[]>`
				SELECT MIN(part) AS label, COUNT(*)::int AS count
				FROM (
					SELECT DISTINCT ON (j.slug, lower(btrim(tok.token)))
						j.slug, btrim(tok.token) AS part
					FROM "JobPostings" j
					CROSS JOIN LATERAL unnest(string_to_array(j.place_of_posting, ',')) AS tok(token)
					WHERE j.is_active = 1
						AND j.place_of_posting IS NOT NULL
						AND btrim(tok.token) <> ''
						AND upper(btrim(tok.token)) <> 'NA'
						AND btrim(tok.token) <> '-'
					ORDER BY j.slug, lower(btrim(tok.token)), btrim(tok.token)
				) split
				GROUP BY lower(part)
			`;
		case 'domicile':
			return db.$queryRaw<MultiValueCount[]>`
				SELECT MIN(part) AS label, COUNT(*)::int AS count
				FROM (
					SELECT DISTINCT ON (j.slug, lower(btrim(tok.token)))
						j.slug, btrim(tok.token) AS part
					FROM "JobPostings" j
					CROSS JOIN LATERAL unnest(string_to_array(j.domicile, ',')) AS tok(token)
					WHERE j.is_active = 1
						AND j.domicile IS NOT NULL
						AND btrim(tok.token) <> ''
						AND upper(btrim(tok.token)) <> 'NA'
						AND btrim(tok.token) <> '-'
					ORDER BY j.slug, lower(btrim(tok.token)), btrim(tok.token)
				) split
				GROUP BY lower(part)
			`;
	}
}
