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
	ident,
	ilikeContains,
	ilikeEndsWith,
	ilikeEquals,
	ilikeStartsWith,
	SqlBuilder
} from '$lib/server/sql';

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
	'degrees',
	'degree_area',
	'donor_name',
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

function keywordFull(q: string, b: SqlBuilder): string {
	return keywordForFields(SEARCHABLE_TEXT_FIELDS, q, b);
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
export function buildJobWhereSql(filters: JobFilters): { whereSql: string; params: unknown[] } {
	const b = new SqlBuilder();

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
		b.and(keywordFull(filters.q, b));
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
