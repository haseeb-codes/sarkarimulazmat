/**
 * Parameterized SQL WHERE / ORDER BY for job list + count — mirrors `buildJobWhere`
 * without going through Prisma's query engine (Worker CPU).
 */
import { getJobCategoryPage, JOB_CATEGORY_COLUMNS } from '$lib/job-category-pages';
import { getDomicileRegion } from '$lib/domicile-regions';
import { JOB_PORTAL_BY_LABEL } from '$lib/job-portals';
import {
	clampAgeFilter,
	expandGradeFilter,
	isCollarFilterActive,
	isQualificationFilterActive,
	selectedCollars,
	selectedQualificationLevels,
	toDateKey,
	type GenderKind,
	type JobSort
} from '$lib/jobs-utils';
import type { JobFilters } from '$lib/server/jobs';
import {
	buildSafeOrTsQuery,
	ident,
	ilikeContains,
	ilikeEndsWith,
	ilikeEquals,
	ilikeStartsWith,
	regexWordMatch,
	SqlBuilder,
	trgmWordSimilar
} from '$lib/server/sql';
import type { PersonalizedContext } from '$lib/server/personalized-jobs';
import {
	DEFAULT_SEARCH_CAPABILITIES,
	type SearchCapabilities
} from '$lib/server/search-capabilities';
import { expandSearchQuery } from '$lib/search-query';

const PRIMARY_KEYWORD_FIELDS = [
	'title',
	'department',
	'project_program_name'
] as const;

const SEARCHABLE_TEXT_FIELDS = [
	'title',
	'department',
	'project_program_name',
	'posted_by',
	'employment_type',
	'grade',
	'grade_derived',
	'degrees',
	'degree_area',
	'education_level',
	'certifications',
	'license_required',
	'place_of_posting',
	'domicile',
	'donor_name',
	'url_web_title',
	'application_postal_address'
] as const;

const CATEGORY_COLUMN_SET = new Set<string>(JOB_CATEGORY_COLUMNS);

function startOfTodayUtc(): Date {
	const d = new Date();
	d.setUTCHours(0, 0, 0, 0);
	return d;
}

function dateFromKey(dateKey: string): Date {
	return new Date(`${dateKey}T00:00:00.000Z`);
}

function fieldContainsTerm(column: string, term: string, b: SqlBuilder): string[] {
	const col = ident(column);
	if (term.length <= 2) {
		return [
			ilikeEquals(col, term, b),
			ilikeStartsWith(col, `${term} `, b),
			ilikeStartsWith(col, `${term}/`, b),
			ilikeStartsWith(col, `${term}-`, b),
			ilikeEndsWith(col, ` ${term}`, b),
			ilikeContains(col, ` ${term} `, b),
			ilikeContains(col, ` ${term}/`, b),
			ilikeContains(col, ` ${term},`, b),
			ilikeContains(col, ` ${term}-`, b),
			ilikeContains(col, `/${term}`, b),
			ilikeContains(col, `(${term}`, b),
			ilikeContains(col, `-${term}`, b),
			ilikeContains(col, `${term}-`, b)
		];
	}
	return [ilikeContains(col, term, b)];
}

function genderMatchSql(kind: GenderKind, b: SqlBuilder): string {
	const g = ident('gender');
	if (kind === 'male') {
		return b.or([
			ilikeEquals(g, 'male', b),
			ilikeEquals(g, 'm', b),
			ilikeStartsWith(g, 'male,', b),
			ilikeContains(g, ', male', b),
			ilikeContains(g, ',male', b)
		]);
	}
	if (kind === 'female') {
		return b.or([
			ilikeContains(g, 'female', b),
			ilikeEquals(g, 'f', b),
			ilikeStartsWith(g, 'f,', b),
			ilikeContains(g, ', f', b)
		]);
	}
	return ilikeContains(g, 'trans', b);
}

function keywordForFields(fields: readonly string[], q: string, b: SqlBuilder): string {
	const phrase = q.trim();
	if (!phrase) return 'FALSE';

	const phraseMatch = b.or(fields.map((f) => ilikeContains(ident(f), phrase, b)));
	const tokens = phrase
		.split(/\s+/)
		.map((t) => t.trim())
		.filter(Boolean);
	if (tokens.length <= 1) return phraseMatch;

	const sameField = b.or(
		fields.map((f) =>
			b.andGroup(tokens.map((token) => ilikeContains(ident(f), token, b)))
		)
	);
	return b.or([phraseMatch, sameField]);
}

function matchTermAcrossFields(fields: readonly string[], term: string, b: SqlBuilder): string {
	const cleaned = term.trim();
	if (!cleaned) return 'FALSE';
	// Short acronyms (CS, IT, HR, LDC, MO, ASI) must match on word boundaries to avoid false positives.
	if (cleaned.length <= 3 && /^[A-Za-z0-9]+$/.test(cleaned)) {
		return b.or(fields.map((f) => regexWordMatch(ident(f), cleaned, b)));
	}
	return b.or(fields.map((f) => ilikeContains(ident(f), cleaned, b)));
}

function keywordFull(q: string, b: SqlBuilder, caps: SearchCapabilities): string {
	const expanded = expandSearchQuery(q);
	if (!expanded.raw) return 'FALSE';

	const candidates: string[] = [];

	// 1. Cross-field AND-of-ORs: every concept token (or one of its Pakistan govt synonyms)
	//    must match in at least one searchable field (fixes multi-word cross-field queries like "lecturer lahore").
	if (expanded.tokenGroups.length) {
		const groupClauses = expanded.tokenGroups.map((group) =>
			b.or(group.map((alt) => matchTermAcrossFields(SEARCHABLE_TEXT_FIELDS, alt, b)))
		);
		candidates.push(b.andGroup(groupClauses));
	}

	// 2. Full-text search with English stemming + synonym expansion via partial GIN index
	if (caps.hasSearchTsv) {
		if (expanded.tsQuery) {
			candidates.push(
				`${ident('search_tsv')} @@ to_tsquery('english', ${b.param(expanded.tsQuery)})`
			);
		}
		candidates.push(
			`${ident('search_tsv')} @@ websearch_to_tsquery('english', ${b.param(expanded.raw)})`
		);
	}

	return candidates.length ? b.or(candidates) : keywordForFields(SEARCHABLE_TEXT_FIELDS, q, b);
}

function categoryTagSql(
	category: ReturnType<typeof getJobCategoryPage>,
	closingOn: string | null,
	b: SqlBuilder
): string | null {
	if (!category) return null;
	if (category.latest_posted_day) return null; // no-op in browse tag filter

	if (category.closing_soon_within_days != null) {
		const dateKey = closingOn ? toDateKey(closingOn) : null;
		if (dateKey) {
			return `${ident('last_date_to_apply')} = ${b.param(dateFromKey(dateKey))}::date`;
		}
		const start = startOfTodayUtc();
		const end = new Date(start);
		end.setUTCDate(end.getUTCDate() + category.closing_soon_within_days);
		return `${ident('last_date_to_apply')} >= ${b.param(start)}::date AND ${ident('last_date_to_apply')} <= ${b.param(end)}::date`;
	}

	const parts: string[] = [];
	if (category.degree_area_terms?.length) {
		parts.push(
			b.or(category.degree_area_terms.flatMap((t) => fieldContainsTerm('degree_area', t, b)))
		);
	}
	if (category.title_terms?.length) {
		parts.push(b.or(category.title_terms.flatMap((t) => fieldContainsTerm('title', t, b))));
	}
	if (category.degrees_terms?.length) {
		parts.push(
			b.or(category.degrees_terms.map((t) => ilikeContains(ident('degrees'), t, b)))
		);
	}
	if (category.education_level_terms?.length) {
		parts.push(
			b.or(
				category.education_level_terms.map((t) =>
					ilikeContains(ident('education_level'), t, b)
				)
			)
		);
	}
	if (category.transgender_applicable) {
		parts.push(ilikeContains(ident('gender'), 'Transgender', b));
	}
	if (category.column && CATEGORY_COLUMN_SET.has(category.column)) {
		parts.push(`${ident(category.column)} = 1`);
	}
	if (!parts.length) return null;

	let match = parts.length === 1 ? parts[0]! : b.or(parts);
	if (category.title_exclude_terms?.length) {
		const excludes = category.title_exclude_terms.map((t) =>
			ilikeContains(ident('title'), t, b)
		);
		match = b.andGroup([match, `NOT ${b.or(excludes)}`]);
	}
	return match;
}

/** Build WHERE clause + bound params mirroring Prisma `buildJobWhere`. */
export function buildJobWhereSql(
	filters: JobFilters,
	caps: SearchCapabilities = DEFAULT_SEARCH_CAPABILITIES
): { whereSql: string; params: unknown[] } {
	const b = new SqlBuilder();

	if (filters.personalized_context) {
		applyPersonalizedContextWhere(filters.personalized_context, b, caps);
	}

	if (!filters.show_expired) {
		b.and(`${ident('is_active')} = 1`);
	}
	b.and(`${ident('row_id')} IS NOT NULL`);

	if (filters.degree_areas.length) {
		const orParts: string[] = [];
		for (const area of filters.degree_areas) {
			orParts.push(ilikeContains(ident('degree_area'), area, b));
			orParts.push(ilikeContains(ident('degrees'), area, b));
		}
		b.and(b.or(orParts));
	}

	if (filters.personalized_degree_terms.length) {
		const orParts: string[] = [];
		for (const term of filters.personalized_degree_terms) {
			const phrase = term.trim();
			if (!phrase) continue;
			orParts.push(ilikeContains(ident('degree_area'), phrase, b));
			orParts.push(ilikeContains(ident('degrees'), phrase, b));
		}
		if (orParts.length) b.and(b.or(orParts));
	}

	if (filters.education_level) {
		b.and(ilikeContains(ident('education_level'), filters.education_level, b));
	}

	if (isQualificationFilterActive(filters)) {
		const levels = selectedQualificationLevels(filters);
		b.and(`${ident('qualification_level')} = ANY(${b.param(levels)}::int[])`);
	}

	if (filters.ad_date) {
		b.and(`${ident('ad_date')} = ${b.param(dateFromKey(filters.ad_date))}::date`);
	}

	if (filters.closing_on) {
		b.and(
			`${ident('last_date_to_apply')} = ${b.param(dateFromKey(filters.closing_on))}::date`
		);
	}

	if (filters.posted_by) {
		b.and(ilikeEquals(ident('posted_by'), filters.posted_by, b));
	}

	if (filters.donor_name) {
		b.and(ilikeEquals(ident('donor_name'), filters.donor_name, b));
	}

	if (filters.portal) {
		const portal = JOB_PORTAL_BY_LABEL.get(filters.portal);
		if (portal?.postedByMatch) {
			b.and(`${ident('posted_by')} = ${b.param(portal.postedByMatch)}`);
		} else {
			const portalMatch = portal?.urlWebTitleMatch ?? filters.portal;
			b.and(ilikeContains(ident('url_web_title'), portalMatch, b));
		}
	}

	if (filters.gender) {
		b.and(genderMatchSql(filters.gender, b));
	}

	if (filters.grade) {
		const grades = expandGradeFilter(filters.grade);
		if (grades.length === 1) {
			b.and(
				b.or([
					ilikeEquals(ident('grade_derived'), grades[0]!, b),
					ilikeEquals(ident('grade'), grades[0]!, b)
				])
			);
		} else {
			b.and(`${ident('grade_derived')} = ANY(${b.param(grades)}::text[])`);
		}
	}

	if (filters.age != null) {
		const userAge = clampAgeFilter(filters.age);
		b.and(
			b.or([
				`(${ident('min_age')} IS NULL AND ${ident('max_age')} IS NULL)`,
				b.andGroup([
					`(${ident('min_age')} IS NULL OR ${ident('min_age')} <= ${b.param(userAge)})`,
					`(${ident('max_age')} IS NULL OR ${ident('max_age')} >= ${b.param(userAge)})`
				])
			])
		);
	}

	if (filters.place_of_posting) {
		b.and(ilikeContains(ident('place_of_posting'), filters.place_of_posting, b));
	}

	if (filters.domicile.length) {
		b.and(
			b.or(filters.domicile.map((value) => ilikeContains(ident('domicile'), value, b)))
		);
	}

	if (filters.domicile_region.length) {
		const regionOr: string[] = [];
		let includeOpenToAll = false;
		for (const key of filters.domicile_region) {
			const region = getDomicileRegion(key);
			if (!region) continue;
			regionOr.push(`${ident(region.column)} = 1`);
			if (region.key === 'sindh_urban' || region.key === 'sindh_rural') {
				regionOr.push(`${ident('domicile_sindh')} = 1`);
			} else if (region.key === 'sindh') {
				regionOr.push(`${ident('domicile_sindh_urban')} = 1`);
				regionOr.push(`${ident('domicile_sindh_rural')} = 1`);
			}
			if (region.key !== 'any') includeOpenToAll = true;
		}
		if (includeOpenToAll) regionOr.push(`${ident('domicile_any')} = 1`);
		if (regionOr.length) b.and(b.or(regionOr));
	}

	if (filters.tag.length) {
		const tagOr: string[] = [];
		for (const slug of filters.tag) {
			const clause = categoryTagSql(
				getJobCategoryPage(slug),
				filters.closing_on,
				b
			);
			if (clause) tagOr.push(clause);
		}
		if (tagOr.length) b.and(b.or(tagOr));
	}

	if (filters.department) {
		b.and(ilikeEquals(ident('department'), filters.department, b));
	}

	if (filters.program) {
		b.and(ilikeContains(ident('project_program_name'), filters.program, b));
	}

	if (isCollarFilterActive(filters)) {
		const collars = selectedCollars(filters);
		b.and(b.or(collars.map((level) => ilikeEquals(ident('collar'), level, b))));
	}

	if (filters.province != null) {
		// Column is text; UI is Provincial (true) vs Federal (false).
		if (filters.province) {
			b.and(
				`LOWER(TRIM(COALESCE(${ident('province')}, ''))) IN ('true','1','t','yes','provincial')`
			);
		} else {
			b.and(
				`(LOWER(TRIM(COALESCE(${ident('province')}, ''))) IN ('false','0','f','no','federal','') OR ${ident('province')} IS NULL)`
			);
		}
	}

	if (filters.keyword) {
		b.and(keywordForFields(PRIMARY_KEYWORD_FIELDS, filters.keyword, b));
	}

	if (filters.q) {
		b.and(keywordFull(filters.q, b, caps));
	}

	const salaryFrom = filters.salary_from ?? filters.min_salary;
	const salaryTo = filters.salary_to;
	if (salaryFrom != null || salaryTo != null) {
		const rangeParts: string[] = [];
		if (salaryFrom != null && salaryFrom > 0) {
			rangeParts.push(`${ident('salary_estimated')} >= ${b.param(salaryFrom)}`);
		}
		if (salaryTo != null) {
			rangeParts.push(`${ident('salary_estimated')} <= ${b.param(salaryTo)}`);
		}
		const listed = rangeParts.length ? b.andGroup(rangeParts) : 'TRUE';
		if (salaryFrom == null || salaryFrom <= 0) {
			b.and(b.or([listed, `${ident('salary_estimated')} IS NULL`]));
		} else {
			b.and(listed);
		}
	} else if (filters.has_salary) {
		b.and(`${ident('salary')} IS NOT NULL`);
	}

	if (filters.permanent_only) {
		b.and(ilikeEquals(ident('employment_type'), 'Permanent', b));
	}

	if (filters.exclude_female_only) {
		const maleEligible = genderMatchSql('male', b);
		const g = ident('gender');
		b.and(
			b.andGroup([
				`(${ident('is_women_only_job')} IS NULL OR ${ident('is_women_only_job')} <> 1)`,
				b.or([
					`${g} IS NULL`,
					`${g} = ''`,
					maleEligible,
					b.andGroup([
						`NOT ${ilikeContains(g, 'female', b)}`,
						`NOT ${ilikeEquals(g, 'f', b)}`,
						`NOT ${ilikeStartsWith(g, 'f,', b)}`,
						`NOT ${ilikeContains(g, ', f', b)}`,
						`NOT ${ilikeContains(g, 'trans', b)}`
					])
				])
			])
		);
	}

	if (filters.women_only) {
		b.and(ilikeContains(ident('gender'), 'Female', b));
	}

	if (filters.transgender_applicable) {
		b.and(ilikeContains(ident('gender'), 'Transgender', b));
	}

	if (filters.disability_quota) {
		b.and(`${ident('disability_quota')} = TRUE`);
	}

	if (filters.minority_quota) {
		b.and(`${ident('minority_quota')} = TRUE`);
	}

	if (filters.personalized_context) {
		applyPersonalizedContextWhere(filters.personalized_context, b, caps);
	}

	if (!filters.show_expired) {
		const startOfToday = startOfTodayUtc();
		b.and(
			b.or([
				`${ident('last_date_to_apply')} IS NULL`,
				`${ident('last_date_to_apply')} >= ${b.param(startOfToday)}::date`
			])
		);
	}

	return { whereSql: b.whereSql, params: b.params };
}

export function buildJobOrderBySql(sort: JobSort): string {
	if (sort === 'closing_soon') {
		return `ORDER BY ${ident('last_date_to_apply')} ASC NULLS LAST, ${ident('row_id')} DESC`;
	}
	if (sort === 'salary') {
		return `ORDER BY ${ident('salary_estimated')} DESC NULLS LAST, ${ident('row_id')} DESC`;
	}
	return `ORDER BY ${ident('ad_date')} DESC NULLS LAST, ${ident('education_years')} DESC NULLS LAST, ${ident('file_creation_date')} DESC NULLS LAST, ${ident('row_id')} DESC`;
}

const INTEREST_MATCH_COLUMNS = [
	'title',
	'department',
	'degree_area',
	'degrees',
	'project_program_name'
] as const;

function buildPersonalizedGenderExclusion(gender: GenderKind, b: SqlBuilder): string {
	const g = ident('gender');
	if (gender === 'male') {
		const maleEligible = genderMatchSql('male', b);
		return b.andGroup([
			`COALESCE(${ident('is_women_only_job')}, 0) <> 1`,
			`COALESCE(${ident('is_transgender_only_job')}, 0) <> 1`,
			b.or([
				`${g} IS NULL`,
				`BTRIM(${g}) = ''`,
				maleEligible,
				b.andGroup([
					`NOT ${ilikeContains(g, 'female', b)}`,
					`NOT ${ilikeEquals(g, 'f', b)}`,
					`NOT ${ilikeStartsWith(g, 'f,', b)}`,
					`NOT ${ilikeContains(g, ', f', b)}`,
					`NOT ${ilikeContains(g, 'trans', b)}`
				])
			])
		]);
	}

	if (gender === 'female') {
		const femaleEligible = genderMatchSql('female', b);
		return b.andGroup([
			`COALESCE(${ident('is_transgender_only_job')}, 0) <> 1`,
			b.or([
				`${g} IS NULL`,
				`BTRIM(${g}) = ''`,
				`COALESCE(${ident('is_women_only_job')}, 0) = 1`,
				`COALESCE(${ident('female_headcount')}, 0) > 0`,
				femaleEligible,
				b.andGroup([
					`NOT ${genderMatchSql('male', b)}`,
					`NOT ${ilikeContains(g, 'trans', b)}`
				])
			])
		]);
	}

	return b.or([
		`${g} IS NULL`,
		`BTRIM(${g}) = ''`,
		`COALESCE(${ident('is_transgender_only_job')}, 0) = 1`,
		ilikeContains(g, 'trans', b)
	]);
}

function buildOpenDegreeClause(ctx: PersonalizedContext, b: SqlBuilder): string | null {
	if (ctx.qualificationLevel == null) return null;
	const da = ident('degree_area');
	const deg = ident('degrees');
	const ql = ident('qualification_level');

	const noDegreeArea = `(NULLIF(BTRIM(COALESCE(${da}, '')), '') IS NULL OR UPPER(BTRIM(${da})) IN ('NA', 'N/A', '-', 'ANY', 'GENERAL', 'ANY DISCIPLINE', 'ANY SUBJECT'))`;
	const noDegrees = `(NULLIF(BTRIM(COALESCE(${deg}, '')), '') IS NULL OR UPPER(BTRIM(${deg})) IN ('NA', 'N/A', '-', 'ANY', 'GENERAL'))`;

	const levelMatch = ctx.allowSixteenYearMasters
		? `(${ql} = ${b.param(ctx.qualificationLevel)} OR (${ql} = 6 AND COALESCE(${ident('education_years')}, 16) <= 16))`
		: `${ql} = ${b.param(ctx.qualificationLevel)}`;

	return b.andGroup([noDegreeArea, noDegrees, levelMatch]);
}

/** Collect terms long enough (>= 5 chars) for typo-tolerant `pg_trgm` `<%` matching. */
function trigramCandidateTerms(ctx: PersonalizedContext): string[] {
	const seen = new Set<string>();
	const terms: string[] = [];
	for (const raw of [...ctx.degreeTerms, ...ctx.interestKeywords]) {
		const cleaned = raw.trim();
		if (cleaned.length < 5) continue;
		const key = cleaned.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		terms.push(cleaned);
		if (terms.length >= 8) break;
	}
	return terms;
}

function personalizedTsQuery(ctx: PersonalizedContext): string | null {
	return buildSafeOrTsQuery([
		...ctx.degreeTerms,
		...ctx.interestKeywords,
		...ctx.certificationTerms
	]);
}

function applyPersonalizedContextWhere(
	ctx: PersonalizedContext,
	b: SqlBuilder,
	caps: SearchCapabilities
): void {
	// 1. Age eligibility with government age relaxation awareness
	if (ctx.age != null) {
		const userAgePh = b.param(ctx.age);
		const relaxPh = b.param(ctx.ageRelaxationYears);
		const relaxationExpr = caps.hasAgeRelaxationYears
			? `CASE WHEN ${ident('age_relaxation_years')} > 0 THEN GREATEST(${ident('age_relaxation_years')}, ${relaxPh}) ELSE 0 END`
			: (() => {
					const ar = ident('age_relaxation');
					return `CASE
			WHEN ${ar} IS NULL
				OR BTRIM(${ar}) = ''
				OR LOWER(BTRIM(${ar})) IN ('no', 'none', 'na', 'n/a', 'nil', '0', '-')
				OR ${ar} ~* '\\mno\\s+(age\\s+)?relaxation\\M'
			THEN 0
			ELSE GREATEST(
				LEAST(
					COALESCE(((regexp_match(${ar}, '(\\d{1,2})\\s*(?:\\+|year|yr)', 'i'))[1])::int, 5),
					15
				),
				${relaxPh}
			)
		END`;
				})();

		b.and(
			b.or([
				`(${ident('min_age')} IS NULL AND ${ident('max_age')} IS NULL)`,
				b.andGroup([
					`(${ident('min_age')} IS NULL OR ${ident('min_age')} <= ${userAgePh})`,
					`(${ident('max_age')} IS NULL OR (${ident('max_age')} + ${relaxationExpr}) >= ${userAgePh})`
				])
			])
		);
	}

	// 2. Qualification hierarchy (ceiling + soft floor for graduates)
	if (ctx.qualificationLevel != null) {
		const ql = ident('qualification_level');
		const ceilingClause = ctx.allowSixteenYearMasters
			? `(${ql} <= ${b.param(ctx.qualificationLevel)} OR (${ql} = 6 AND COALESCE(${ident('education_years')}, 16) <= 16))`
			: `${ql} <= ${b.param(ctx.qualificationLevel)}`;

		const bounds = [ceilingClause];
		if (ctx.minQualificationLevel != null && ctx.minQualificationLevel > 0) {
			bounds.push(`${ql} >= ${b.param(ctx.minQualificationLevel)}`);
		}
		b.and(b.or([`${ql} IS NULL`, b.andGroup(bounds)]));
	}

	// 3. Exclude blue-collar labor jobs for graduates unless user interests ask for them
	if (ctx.excludeBlueCollar) {
		b.and(`(${ident('collar')} IS NULL OR LOWER(BTRIM(${ident('collar')})) <> 'blue')`);
	}

	// 4. Gender eligibility (male, female, transgender)
	if (ctx.gender) {
		b.and(buildPersonalizedGenderExclusion(ctx.gender, b));
	}

	// 5. Hide retired army officer jobs from civilians
	if (ctx.excludeArmyOfficerOnly) {
		b.and(`COALESCE(${ident('is_army_officer_required')}, 0) <> 1`);
	}

	// 6. Experience ceiling
	if (ctx.yearsOfExperience != null) {
		b.and(`(${ident('experience')} IS NULL OR ${ident('experience')} <= ${b.param(ctx.yearsOfExperience)})`);
	}

	// 7. Background & interest match (OR across category flags, word-bounded degree terms,
	//    interest keywords, certifications/licenses, FTS stemming, pg_trgm spelling variants,
	//    and open-degree posts at user's level)
	const bgParts: string[] = [];

	for (const col of ctx.categoryColumns) {
		if (CATEGORY_COLUMN_SET.has(col)) {
			bgParts.push(`${ident(col)} = 1`);
		}
	}

	for (const term of ctx.degreeTerms) {
		bgParts.push(regexWordMatch(ident('degree_area'), term, b));
		bgParts.push(regexWordMatch(ident('degrees'), term, b));
	}

	for (const kw of ctx.interestKeywords) {
		for (const col of INTEREST_MATCH_COLUMNS) {
			bgParts.push(regexWordMatch(ident(col), kw, b));
		}
	}

	for (const cert of ctx.certificationTerms) {
		bgParts.push(regexWordMatch(ident('certifications'), cert, b));
		bgParts.push(regexWordMatch(ident('license_required'), cert, b));
		bgParts.push(regexWordMatch(ident('degree_area'), cert, b));
	}

	if (caps.hasSearchTsv) {
		const tsQuery = personalizedTsQuery(ctx);
		if (tsQuery) {
			bgParts.push(`${ident('search_tsv')} @@ to_tsquery('english', ${b.param(tsQuery)})`);
		}
	}

	if (caps.hasPgTrgm) {
		for (const term of trigramCandidateTerms(ctx)) {
			bgParts.push(trgmWordSimilar(ident('degree_area'), term, b));
			bgParts.push(trgmWordSimilar(ident('title'), term, b));
		}
	}

	if (bgParts.length > 0) {
		const openDegree = buildOpenDegreeClause(ctx, b);
		if (openDegree) bgParts.push(openDegree);
		b.and(b.or(bgParts));
	}
}

/**
 * Build a Postgres integer relevance score expression for personalized ORDER BY.
 * Returns empty string + empty params if no scoring criteria exist.
 */
export function buildPersonalizedScoreSql(
	ctx: PersonalizedContext,
	caps: SearchCapabilities = DEFAULT_SEARCH_CAPABILITIES
): {
	scoreSql: string;
	params: unknown[];
} {
	const b = new SqlBuilder();
	const scoreTerms: string[] = [];

	const validCols = ctx.categoryColumns.filter((col) => CATEGORY_COLUMN_SET.has(col));
	if (validCols.length) {
		const cond = b.or(validCols.map((col) => `${ident(col)} = 1`));
		scoreTerms.push(`CASE WHEN ${cond} THEN 40 ELSE 0 END`);
	}

	if (ctx.degreeTerms.length) {
		const cond = b.or(
			ctx.degreeTerms.flatMap((term) => [
				regexWordMatch(ident('degree_area'), term, b),
				regexWordMatch(ident('degrees'), term, b)
			])
		);
		scoreTerms.push(`CASE WHEN ${cond} THEN 35 ELSE 0 END`);
	}

	if (ctx.interestKeywords.length) {
		const cond = b.or(
			ctx.interestKeywords.flatMap((kw) =>
				INTEREST_MATCH_COLUMNS.map((col) => regexWordMatch(ident(col), kw, b))
			)
		);
		scoreTerms.push(`CASE WHEN ${cond} THEN 30 ELSE 0 END`);
	}

	if (caps.hasSearchTsv) {
		const tsQuery = personalizedTsQuery(ctx);
		if (tsQuery) {
			const tsqPh = b.param(tsQuery);
			scoreTerms.push(
				`LEAST(ROUND(ts_rank_cd(${ident('search_tsv')}, to_tsquery('english', ${tsqPh}), 1) * 30)::int, 30)`
			);
		}
	}

	if (caps.hasPgTrgm) {
		const trgmTerms = trigramCandidateTerms(ctx);
		if (trgmTerms.length) {
			const cond = b.or(
				trgmTerms.flatMap((term) => [
					trgmWordSimilar(ident('degree_area'), term, b),
					trgmWordSimilar(ident('title'), term, b)
				])
			);
			scoreTerms.push(`CASE WHEN ${cond} THEN 15 ELSE 0 END`);
		}
	}

	if (ctx.qualificationLevel != null) {
		const ql = ident('qualification_level');
		const exactPh = b.param(ctx.qualificationLevel);
		const prevLevel = Math.max(0, ctx.qualificationLevel - 1);
		if (ctx.allowSixteenYearMasters) {
			scoreTerms.push(
				`CASE WHEN ${ql} = ${exactPh} THEN 20 WHEN ${ql} = 6 AND COALESCE(${ident('education_years')}, 16) <= 16 THEN 18 WHEN ${ql} = ${b.param(prevLevel)} THEN 8 ELSE 0 END`
			);
		} else {
			scoreTerms.push(
				`CASE WHEN ${ql} = ${exactPh} THEN 20 WHEN ${ql} = ${b.param(prevLevel)} THEN 8 ELSE 0 END`
			);
		}
	}

	if (ctx.certificationTerms.length) {
		const cond = b.or(
			ctx.certificationTerms.flatMap((cert) => [
				regexWordMatch(ident('certifications'), cert, b),
				regexWordMatch(ident('license_required'), cert, b)
			])
		);
		scoreTerms.push(`CASE WHEN ${cond} THEN 15 ELSE 0 END`);
	}

	if (ctx.boostDisabilityQuota) {
		scoreTerms.push(`CASE WHEN ${ident('disability_quota')} = TRUE THEN 15 ELSE 0 END`);
	}

	if (ctx.boostMinorityQuota) {
		scoreTerms.push(`CASE WHEN ${ident('minority_quota')} = TRUE THEN 15 ELSE 0 END`);
	}

	if (ctx.boostArmyOfficer) {
		scoreTerms.push(`CASE WHEN ${ident('is_army_officer_required')} = 1 THEN 15 ELSE 0 END`);
	}

	if (ctx.boostFemaleQuota) {
		scoreTerms.push(
			`CASE WHEN COALESCE(${ident('is_women_only_job')}, 0) = 1 OR COALESCE(${ident('female_headcount')}, 0) > 0 THEN 10 ELSE 0 END`
		);
	}

	if (ctx.yearsOfExperience != null && ctx.yearsOfExperience >= 2) {
		scoreTerms.push(
			`CASE WHEN ${ident('experience')} IS NOT NULL AND ${ident('experience')} BETWEEN 1 AND ${b.param(ctx.yearsOfExperience)} THEN 10 ELSE 0 END`
		);
	}

	if (!scoreTerms.length) return { scoreSql: '', params: [] };
	return { scoreSql: `(${scoreTerms.join(' + ')})`, params: b.params };
}

/**
 * Build a Postgres integer relevance score for free-text `?q=...` searches.
 * Used as a tie-breaker under `ad_date DESC` (keeping latest posted jobs on top)
 * and as the primary key when `sort=relevance` ("Best Match") is explicitly selected.
 */
export function buildSearchScoreSql(
	q: string,
	caps: SearchCapabilities = DEFAULT_SEARCH_CAPABILITIES
): { scoreSql: string; params: unknown[] } {
	const expanded = expandSearchQuery(q);
	if (!expanded.raw) return { scoreSql: '', params: [] };

	const b = new SqlBuilder();
	const scoreTerms: string[] = [];

	// Exact / prefix / contains match on job title (strongest signal)
	scoreTerms.push(`CASE WHEN ${ilikeStartsWith(ident('title'), expanded.raw, b)} THEN 50 ELSE 0 END`);
	scoreTerms.push(`CASE WHEN ${ilikeContains(ident('title'), expanded.raw, b)} THEN 35 ELSE 0 END`);

	// Degree area / degrees match
	const degreeCond = b.or([
		ilikeContains(ident('degree_area'), expanded.raw, b),
		ilikeContains(ident('degrees'), expanded.raw, b)
	]);
	scoreTerms.push(`CASE WHEN ${degreeCond} THEN 25 ELSE 0 END`);

	// Department match
	scoreTerms.push(`CASE WHEN ${ilikeContains(ident('department'), expanded.raw, b)} THEN 15 ELSE 0 END`);

	// Weighted full-text rank (Weight A: title/degree, B: dept/grade, C: domicile/place/donor)
	if (caps.hasSearchTsv && expanded.tsQuery) {
		const tsqPh = b.param(expanded.tsQuery);
		scoreTerms.push(
			`LEAST(ROUND(ts_rank_cd(${ident('search_tsv')}, to_tsquery('english', ${tsqPh}), 1) * 30)::int, 30)`
		);
	}

	// Trigram similarity bonus on title
	if (caps.hasPgTrgm && expanded.raw.length >= 3) {
		const qPh = b.param(expanded.raw);
		scoreTerms.push(
			`LEAST(ROUND(word_similarity(${qPh}, COALESCE(${ident('title')}, '')) * 15)::int, 15)`
		);
	}

	return { scoreSql: `(${scoreTerms.join(' + ')})`, params: b.params };
}

const FUZZY_TRGM_COLUMNS = [
	'title',
	'degree_area',
	'degrees',
	'department',
	'place_of_posting'
] as const;

/**
 * Build a typo-tolerant `pg_trgm` fallback WHERE clause preserving all non-`q` filters.
 * Uses GIN-indexable `<%` word similarity across title, degree_area, degrees, department, and city.
 */
export function buildFuzzySearchWhereSql(
	filters: JobFilters,
	caps: SearchCapabilities
): { whereSql: string; params: unknown[] } {
	const rawQ = filters.q?.trim();
	if (!rawQ || !caps.hasPgTrgm) {
		return buildJobWhereSql(filters, caps);
	}

	const withoutQ: JobFilters = { ...filters, q: null };
	const base = buildJobWhereSql(withoutQ, caps);
	const extra = new SqlBuilder();

	const expanded = expandSearchQuery(rawQ);
	const candidateTerms = new Set<string>();
	if (rawQ.length >= 4) candidateTerms.add(rawQ);
	for (const tok of expanded.coreTokens) {
		if (tok.length >= 4) candidateTerms.add(tok);
	}

	const trgmClauses: string[] = [];
	for (const term of [...candidateTerms].slice(0, 4)) {
		const termPh = extra.param(term);
		// Fallback only runs when exact + FTS returned 0 rows; 0.42 threshold catches
		// transpositions ("compuetr" -> "computer") as well as substitutions ("lecturar").
		for (const col of FUZZY_TRGM_COLUMNS) {
			trgmClauses.push(`word_similarity(${termPh}, COALESCE(${ident(col)}, '')) >= 0.42`);
		}
	}

	if (!trgmClauses.length) return base;

	const shiftedClause = extra
		.or(trgmClauses)
		.replace(/\$(\d+)/g, (_, n: string) => `$${Number(n) + base.params.length}`);

	const whereSql = base.whereSql
		? `${base.whereSql} AND (${shiftedClause})`
		: `WHERE (${shiftedClause})`;

	return { whereSql, params: [...base.params, ...extra.params] };
}

/** Trigram similarity score for ordering typo-fallback results within the same posting date. */
export function buildFuzzySearchScoreSql(q: string): { scoreSql: string; params: unknown[] } {
	const rawQ = q.trim();
	if (!rawQ) return { scoreSql: '', params: [] };
	const b = new SqlBuilder();
	const qPh = b.param(rawQ);
	const scoreSql = `GREATEST(
		word_similarity(${qPh}, COALESCE(${ident('title')}, '')),
		word_similarity(${qPh}, COALESCE(${ident('degree_area')}, '')),
		word_similarity(${qPh}, COALESCE(${ident('department')}, '')),
		word_similarity(${qPh}, COALESCE(${ident('place_of_posting')}, ''))
	)`;
	return { scoreSql, params: b.params };
}

/** Columns needed for list cards / infinite scroll. */
export const LIST_JOB_SQL_COLUMNS = [
	'row_id',
	'slug',
	'title',
	'department',
	'education_level',
	'project_program_name',
	'degree_area',
	'degrees',
	'grade',
	'place_of_posting',
	'domicile',
	'gender',
	'disability_quota',
	'collar',
	'donor_name',
	'salary',
	'min_age',
	'max_age',
	'ad_date',
	'last_date_to_apply',
	'cloudflare_file_path',
	'application_online_address',
	'email',
	'url_web_title',
	...JOB_CATEGORY_COLUMNS
]
	.map(ident)
	.join(', ');
