import type { JobCategoryColumn } from '$lib/job-category-pages';
import {
	isAgeFilterActive,
	isQualificationFilterActive,
	parseGenderFilter,
	QUALIFICATION_LEVEL_LABELS,
	type GenderKind
} from '$lib/jobs-utils';
import {
	educationStringToQualificationLevel,
	getProfileDomicileLabel,
	isSixteenYearBachelorsDegree,
	normalizePreferredEmploymentType,
	normalizeProfileDomicile,
	type PersonalizedSummary
} from '$lib/profile-options';
import type { JobFilters } from '$lib/server/jobs';
import {
	getJobInterestKeywords,
	getProfileById,
	type UserProfileRecord
} from '$lib/server/user-profile';

/**
 * Server-only personalization rules applied in SQL (never serialized into URLs).
 */
export type PersonalizedContext = {
	/** Effective user age from DOB (null when manually overridden via URL `age`). */
	age: number | null;
	/** Maximum applicable age relaxation years when the job permits age relaxation. */
	ageRelaxationYears: number;
	/** User's numeric qualification level (0–7), null when manually overridden via URL. */
	qualificationLevel: number | null;
	/** Soft lower qualification floor so graduates aren't flooded with primary/middle jobs. */
	minQualificationLevel: number | null;
	/** True when user has a 4/5-year 16-year-equivalent Bachelor's (BS, BE, MBBS, LLB, etc.). */
	allowSixteenYearMasters: boolean;
	/** Hide blue-collar labor jobs for graduates unless user interests explicitly target them. */
	excludeBlueCollar: boolean;
	/** User's gender for eligibility exclusions. */
	gender: GenderKind | null;
	/** Hide `is_army_officer_required = 1` for civilians. */
	excludeArmyOfficerOnly: boolean;
	/** Boost `is_army_officer_required = 1` for ex-servicemen. */
	boostArmyOfficer: boolean;
	/** User's years of experience (excludes jobs strictly requiring more). */
	yearsOfExperience: number | null;
	/** Cleaned, meaningful degree & specialization terms (word-bounded matching). */
	degreeTerms: string[];
	/** Allowlisted `JobPostings.is_*_job` columns inferred from profile + interests. */
	categoryColumns: JobCategoryColumn[];
	/** User's job interest keywords from `user_job_interests`. */
	interestKeywords: string[];
	/** User's certifications & licenses (matched against certifications / license_required). */
	certificationTerms: string[];
	/** Non-exclusive relevance boosts for quotas. */
	boostDisabilityQuota: boolean;
	boostMinorityQuota: boolean;
	boostFemaleQuota: boolean;
	/** Transparent UI summary of applied profile rules. */
	summary: PersonalizedSummary;
};

/**
 * Generic degree prefixes & noise words stripped when extracting standalone tokens.
 * Full phrases (e.g. "Computer Science", "Civil Engineering") are preserved separately.
 */
const DEGREE_STOP_WORDS = new Set([
	'a',
	'an',
	'and',
	'or',
	'of',
	'in',
	'the',
	'for',
	'with',
	'to',
	'on',
	'by',
	'at',
	'from',
	'degree',
	'degrees',
	'hons',
	'honours',
	'honors',
	'pass',
	'program',
	'programme',
	'study',
	'studies',
	'general',
	'subject',
	'subjects',
	'field',
	'fields',
	'area',
	'areas',
	'level',
	'equivalent',
	'years',
	'year',
	// Generic degree prefixes that cause massive false positives as standalone tokens
	'bs',
	'ba',
	'be',
	'bsc',
	'ms',
	'ma',
	'msc',
	'mphil',
	'phil',
	'phd',
	'bachelor',
	'bachelors',
	'master',
	'masters',
	'graduate',
	'graduation',
	'postgraduate',
	'post',
	'diploma',
	'certificate',
	'certification',
	'associate',
	'intermediate',
	'inter',
	'matric',
	'matriculation',
	'primary',
	'middle',
	'literate',
	'science',
	'sciences',
	'arts',
	'art',
	'engineering',
	'engineer',
	'technology',
	'technologies',
	'tech',
	'management',
	'administration',
	'applied',
	'professional',
	'registered',
	'registration',
	'license',
	'licence'
]);

/** Meaningful short acronyms allowed as standalone word-bounded tokens. */
const ALLOWED_SHORT_ACRONYMS = new Set([
	'cs',
	'it',
	'ai',
	'ml',
	'hr',
	'ca',
	'ir',
	'ot',
	'gis',
	'mbbs',
	'bds',
	'dpt',
	'llb',
	'llm',
	'mba',
	'bba',
	'mpa',
	'mph',
	'dae',
	'dit',
	'lhv',
	'mlt',
	'dvm',
	'acca',
	'acma',
	'icma',
	'fcma',
	'caf',
	'cfa',
	'fcps',
	'mcps',
	'bscs',
	'bsse',
	'bsit',
	'bsn',
	'mcs',
	'mit',
	'pec',
	'pmdc',
	'pnc',
	'ltv',
	'htv',
	'bed',
	'med',
	'bcom',
	'mcom',
	'icom',
	'dcom',
	'hrm',
	'scm',
	'seo'
]);

/**
 * Deterministic mapping from profile text (degrees, specializations, licenses, interests)
 * to pre-classified boolean columns on `JobPostings`.
 */
const CATEGORY_RULES: { pattern: RegExp; columns: JobCategoryColumn[] }[] = [
	{
		pattern: /\b(computer\s+sciences?|bscs|bsse|mcs|software\s+eng\w*|software\s+dev\w*|web\s+dev\w*|app\s+dev\w*|android|ios|full\s*stack|programming|programmer|developer|computing|cs)\b/i,
		columns: ['is_computer_science_job', 'is_information_technology_job']
	},
	{
		pattern: /\b(information\s+technology|bsit|mit|msit|cyber\s*security|networking|network\s+eng\w*|system\s+admin\w*|database|dit|mis|information\s+systems?|it)\b/i,
		columns: ['is_information_technology_job', 'is_computer_science_job']
	},
	{
		pattern: /\b(data\s+scien\w*|data\s+analy\w*|machine\s+learning|artificial\s+intelligence|deep\s+learning|nlp|big\s+data|business\s+intelligence|mlops|ai|ml)\b/i,
		columns: ['is_data_science_job', 'is_computer_science_job']
	},
	{
		pattern: /\b(statistic\w*|biostatistic\w*|econometric\w*)\b/i,
		columns: ['is_statistician_job']
	},
	{
		pattern: /\b(mbbs|fcps|mcps|pmdc|medical\s+officer|doctor|physician|surgeon|cardiolog\w*|gynae\w*|pediatric\w*|paediatric\w*|radiolog\w*|patholog\w*|dermatolog\w*|neurolog\w*|oncolog\w*|psychiatr\w*|anesthes\w*|anaesthes\w*|urolog\w*|ophthalmolog\w*|orthop\w*)\b/i,
		columns: ['is_mbbs_job']
	},
	{
		pattern: /\b(bds|dental|dentist\w*|orthodont\w*|prosthodont\w*|periodont\w*|maxillofacial)\b/i,
		columns: ['is_bds_job']
	},
	{
		pattern: /\b(dpt|physiotherap\w*|physical\s+therap\w*|rehabilitation\s+scien\w*)\b/i,
		columns: ['is_dpt_job']
	},
	{
		pattern: /\b(nursing|bsn|msn|nurses?|lhv|midwif\w*|pnc|charge\s+nurse|staff\s+nurse)\b/i,
		columns: ['is_nursing_job']
	},
	{
		pattern: /\b(pharm[\s-]?d|b[\s-]?pharm|pharmacy|pharmacist\w*|pharmaceutical\w*)\b/i,
		columns: ['is_pharmacist_job']
	},
	{
		pattern: /\b(allied\s+health|paramedic\w*|mlt|medical\s+lab\w*|lab\s+tech\w*|dispenser|dispensing|radiography|imaging\s+tech\w*|optometr\w*|dialysis|operation\s+theat\w*|ot\s+tech\w*|ecg\s+tech\w*|ultrasound|perfusion\w*|speech\s+therap\w*|audiolog\w*|nutrition\w*|dietetic\w*)\b/i,
		columns: ['is_allied_health_job']
	},
	{
		pattern: /\b(civil\s+eng\w*|b\.?\s*tech\s+civil|be\s+civil|structural\s+eng\w*|highway\s+eng\w*|transportation\s+eng\w*|water\s+resource\w*|quantity\s+survey\w*|construction\s+management|civil)\b/i,
		columns: ['is_civil_engineer_job']
	},
	{
		pattern: /\b(mechanical\s+eng\w*|be\s+mechanical|b\.?\s*tech\s+mechanical|hvac|thermal|automobile|automotive|industrial\s+eng\w*|manufacturing\s+eng\w*|mechanical)\b/i,
		columns: ['is_mechanical_engineer_job']
	},
	{
		pattern: /\b(electrical\s+eng\w*|electronic\w*|telecom\w*|power\s+eng\w*|embedded\s+system\w*|instrumentation|control\s+eng\w*|electrical)\b/i,
		columns: ['is_electrical_engineer_job']
	},
	{
		pattern: /\b(chemical\s+eng\w*|metallurg\w*|materials?\s+eng\w*|petroleum|polymer|mining\s+eng\w*|petrochemical\w*)\b/i,
		columns: ['is_chemical_metallurgy_engineer_job']
	},
	{
		pattern: /\b(mechatronic\w*|robotics|automation\s+eng\w*)\b/i,
		columns: ['is_mechatronics_engineer_job']
	},
	{
		pattern: /\b(aviation|aeronautic\w*|aerospace|avionic\w*|pilot|atpl|cpl)\b/i,
		columns: ['is_aviation_aeronautics_job']
	},
	{
		pattern: /\b(dae|associate\s+engineer\w*|polytechnic)\b/i,
		columns: ['is_dae_job']
	},
	{
		pattern: /\b(ll\.?\s*b|ll\.?\s*m|laws?|legal|advocate|bar\s+council|litigation|shariah\s+law|jurisprudence|j\.?\s*d)\b/i,
		columns: ['is_llb_job']
	},
	{
		pattern: /\b(b\.?\s*ed|m\.?\s*ed|education\s+degree|education\s+leadership|teacher\s+education|special\s+education|early\s+childhood|curriculum)\b/i,
		columns: ['is_education_degree_job', 'is_teaching_job']
	},
	{
		pattern: /\b(teach\w*|lecturer\w*|professor\w*|instructor\w*|educator\w*|principal|headmaster|headmistress|tutor|sst|est|pst|ese|sese)\b/i,
		columns: ['is_teaching_job']
	},
	{
		pattern: /\b(mba|bba|business\s+admin\w*|public\s+admin\w*|mpa|project\s+management|supply\s+chain|human\s+resources?|hrm|hr|management\s+scien\w*|marketing)\b/i,
		columns: ['is_mba_job', 'is_management_job']
	},
	{
		pattern: /\b(m\.?\s*com|mcom)\b/i,
		columns: ['is_mcom_job', 'is_commerce_job', 'is_accounting_finance_job']
	},
	{
		pattern: /\b(b\.?\s*com|bcom)\b/i,
		columns: ['is_bcom_job', 'is_commerce_job', 'is_accounting_finance_job']
	},
	{
		pattern: /\b(commerce|i\.?\s*com|d\.?\s*com)\b/i,
		columns: ['is_commerce_job']
	},
	{
		pattern: /\b(account\w*|finance|financial|audit\w*|ca|caf|icap|pipfa|taxation|banking|treasury|budget\w*|cfa)\b/i,
		columns: ['is_accounting_finance_job']
	},
	{
		pattern: /\b(acca)\b/i,
		columns: ['is_acca_job', 'is_accounting_finance_job']
	},
	{
		pattern: /\b(acma|icma|fcma|cma)\b/i,
		columns: ['is_acma_job', 'is_accounting_finance_job']
	},
	{
		pattern: /\b(economi\w*)\b/i,
		columns: ['is_economist_job']
	},
	{
		pattern: /\b(agricultur\w*|agronom\w*|horticultur\w*|forestry|livestock|dvm|veterinar\w*|fisher\w*|food\s+scien\w*|entomolog\w*|soil\s+scien\w*|plant\s+breeding|plant\s+pathology|agribusiness)\b/i,
		columns: ['is_agriculture_job']
	},
	{
		pattern: /\b(environment\w*|climate\s+change|ecolog\w*|biodiversity|conservation)\b/i,
		columns: ['is_environmental_sciences_job']
	},
	{
		pattern: /\b(psycholog\w*|clinical\s+psych\w*|counsel\w*)\b/i,
		columns: ['is_psychology_job', 'is_social_science_job']
	},
	{
		pattern: /\b(islamic\w*|islamiat|islamiyat|shariah|shahadat\w*|arabic|usooluddin|theolog\w*)\b/i,
		columns: ['is_islamic_studies_job']
	},
	{
		pattern: /\b(communication\s+stud\w*|mass\s+comm\w*|journalis\w*|media\s+stud\w*|public\s+relation\w*|broadcast\w*)\b/i,
		columns: ['is_communication_studies_job']
	},
	{
		pattern: /\b(sociolog\w*|social\s+work|social\s+scien\w*|political\s+scien\w*|international\s+relation\w*|anthropolog\w*|criminolog\w*|public\s+policy|gender\s+stud\w*|development\s+stud\w*|demograph\w*|population\s+stud\w*|ir)\b/i,
		columns: ['is_social_science_job']
	},
	{
		pattern: /\b(police|constable|sub[\s-]?inspector|asi|law\s+enforcement|levies|rangers|counter\s+terrorism|security\s+officer|warden)\b/i,
		columns: ['is_law_enforcement_job']
	},
	{
		pattern: /\b(driver\w*|driving|ltv|htv|chauffeur)\b/i,
		columns: ['is_driver_job']
	},
	{
		pattern: /\b(cook\w*|chef|culinary|kitchen|baker)\b/i,
		columns: ['is_cooking_job']
	},
	{
		pattern: /\b(naib\s+qasid|peon|office\s+boy|messenger|orderly)\b/i,
		columns: ['is_naib_qasid_job']
	}
];

/** Keywords indicating the user explicitly wants blue-collar / support roles. */
const BLUE_COLLAR_INTEREST_RE =
	/\b(driver|ltv|htv|naib\s+qasid|peon|cook|chef|sweeper|sanitary|cleaner|guard|chowkidar|mali|gardener|attendant|helper|labour|labor|loader|messenger|security\s+guard)\b/i;

/** Domicile regions granted extra age relaxation in Pakistan federal/provincial rules. */
const RELAXED_DOMICILE_REGIONS = new Set(['balochistan', 'sindh_rural', 'fata', 'gb', 'ajk']);

function ageFromDateOfBirth(dob: Date | string): number | null {
	const date = dob instanceof Date ? dob : new Date(dob);
	if (Number.isNaN(date.getTime())) return null;
	const today = new Date();
	let age = today.getUTCFullYear() - date.getUTCFullYear();
	const monthDelta = today.getUTCMonth() - date.getUTCMonth();
	if (monthDelta < 0 || (monthDelta === 0 && today.getUTCDate() < date.getUTCDate())) {
		age -= 1;
	}
	if (!Number.isFinite(age) || age < 16 || age > 80) return null;
	return age;
}

/**
 * Compute applicable Pakistan government age relaxation years for the user's profile
 * (only applied in SQL when a posting permits `age_relaxation`).
 */
export function computeProfileAgeRelaxationYears(profile: UserProfileRecord): number {
	// Standard general age relaxation across FPSC / PPSC / provincial rules is 5 years.
	let relaxation = 5;

	const gender = parseGenderFilter(profile.gender);
	if (gender === 'female') {
		// Provincial PSCs (e.g. PPSC) grant 5 general + 3 female = 8 years.
		relaxation = Math.max(relaxation, 8);
	}

	const domicile = normalizeProfileDomicile(profile.domicile_region);
	if (domicile && RELAXED_DOMICILE_REGIONS.has(domicile)) {
		// Scheduled/under-developed regions receive 5 + 3 = 8 years.
		relaxation = Math.max(relaxation, 8);
	}

	if (profile.religion === 'non_muslim') {
		relaxation = Math.max(relaxation, 8);
	}

	if (profile.is_govt_servant) {
		relaxation = Math.max(relaxation, 10);
	}

	if (profile.has_disability || profile.is_ex_serviceman) {
		// Disabled candidates and ex-servicemen typically receive 10–15 years.
		relaxation = Math.max(relaxation, 15);
	}

	return relaxation;
}

/**
 * Extract clean, word-bounded search terms from profile degrees & specializations.
 * Strips generic degree prefixes ("BS", "MS", "MA", "Science", "Engineering") as standalone
 * tokens while preserving full meaningful phrases and acronyms.
 */
export function fuzzyDegreeTermsFromProfile(
	degreeTitle: string | null | undefined,
	degreeSpecialization: string | null | undefined,
	additionalDegrees: string[] = []
): string[] {
	const terms = new Set<string>();

	const stripLeadingDegreePrefix = (value: string): string =>
		value
			.replace(
				/^(?:b\.?\s*s\.?|b\.?\s*a\.?|b\.?\s*sc\.?|b\.?\s*e\.?|b\.?\s*tech|m\.?\s*s\.?|m\.?\s*a\.?|m\.?\s*sc\.?|m\.?\s*phil|ph\.?\s*d\.?|bachelor(?:'s|s)?(?:\s+of\s+(?:science|arts|engineering))?|master(?:'s|s)?(?:\s+of\s+(?:science|arts|philosophy))?|diploma(?:\s+in)?)\s+(?:in\s+|of\s+)?/i,
				''
			)
			.trim();

	for (const raw of [degreeTitle, degreeSpecialization, ...additionalDegrees]) {
		const value = raw?.trim();
		if (!value) continue;

		const cleanedPhrase = value
			.replace(/&/g, ' and ')
			.replace(/[(),]+/g, ' ')
			.replace(/\s+/g, ' ')
			.trim();

		const stripped = stripLeadingDegreePrefix(cleanedPhrase);
		const candidatePhrases = [stripped || cleanedPhrase];
		if (
			cleanedPhrase.toLowerCase() !== (stripped || '').toLowerCase() &&
			ALLOWED_SHORT_ACRONYMS.has(cleanedPhrase.toLowerCase().replace(/[^a-z0-9]/g, ''))
		) {
			candidatePhrases.push(cleanedPhrase);
		}

		for (const phrase of candidatePhrases) {
			const lowerPhrase = phrase.toLowerCase();
			if (phrase.length >= 2 && !DEGREE_STOP_WORDS.has(lowerPhrase)) {
				terms.add(phrase);
			}

			// Extract individual meaningful tokens (never raw generic prefixes)
			const normalizedTokens = phrase
				.replace(/[./_\-]+/g, ' ')
				.replace(/\s+/g, ' ')
				.trim()
				.split(' ');

			for (const token of normalizedTokens) {
				const clean = token.trim();
				if (clean.length < 2) continue;
				const lower = clean.toLowerCase();
				if (DEGREE_STOP_WORDS.has(lower)) continue;
				if (clean.length <= 3 && !ALLOWED_SHORT_ACRONYMS.has(lower)) continue;
				terms.add(clean);
			}
		}
	}

	return [...terms].slice(0, 16);
}

/** Map profile degrees, specializations, licenses, and interests to `JobPostings.is_*_job` flags. */
export function mapProfileToCategoryColumns(texts: (string | null | undefined)[]): JobCategoryColumn[] {
	const combined = texts
		.map((t) => t?.trim())
		.filter((t): t is string => Boolean(t))
		.join(' | ');
	if (!combined) return [];

	const matched = new Set<JobCategoryColumn>();
	for (const rule of CATEGORY_RULES) {
		if (rule.pattern.test(combined)) {
			for (const col of rule.columns) {
				matched.add(col);
			}
		}
	}
	return [...matched];
}

/** Extract clean, short certification / license tokens for SQL matching. */
function cleanCertificationTerms(items: string[]): string[] {
	const terms = new Set<string>();
	for (const raw of items) {
		const trimmed = raw.trim();
		if (!trimmed) continue;
		// Strip trailing descriptive labels like "PEC Registration" -> "PEC"
		const core = trimmed
			.replace(/\s*\([^)]*\)/g, '')
			.replace(/\b(registration|license|licence|certificate|diploma|driving)\b/gi, '')
			.replace(/\s+/g, ' ')
			.trim();
		if (core.length >= 2) terms.add(core);
		else if (trimmed.length >= 2) terms.add(trimmed);
	}
	return [...terms].slice(0, 15);
}

function buildPersonalizedContext(
	profile: UserProfileRecord,
	interestKeywords: string[],
	urlFilters: JobFilters
): PersonalizedContext {
	const computedAge = profile.date_of_birth ? ageFromDateOfBirth(profile.date_of_birth) : null;
	const hasExplicitAge = isAgeFilterActive(urlFilters);
	const effectiveAge = hasExplicitAge ? null : computedAge;
	const ageRelaxationYears = computeProfileAgeRelaxationYears(profile);

	const mappedQualLevel = educationStringToQualificationLevel(
		profile.highest_degree,
		profile.degree_title
	);
	const hasExplicitQual =
		isQualificationFilterActive(urlFilters) || Boolean(urlFilters.education_level);
	const qualificationLevel = hasExplicitQual ? null : mappedQualLevel;

	let minQualificationLevel: number | null = null;
	if (qualificationLevel != null) {
		if (qualificationLevel >= 5) minQualificationLevel = 4;
		else if (qualificationLevel === 4) minQualificationLevel = 3;
		else minQualificationLevel = 0;
	}

	const allowSixteenYearMasters =
		qualificationLevel === 5 &&
		isSixteenYearBachelorsDegree(profile.degree_title, profile.highest_degree);

	const wantsBlueCollar = interestKeywords.some((kw) => BLUE_COLLAR_INTEREST_RE.test(kw));
	const excludeBlueCollar =
		qualificationLevel != null && qualificationLevel >= 5 && !wantsBlueCollar;

	const gender = parseGenderFilter(profile.gender);
	const excludeArmyOfficerOnly = !profile.is_ex_serviceman;
	const boostArmyOfficer = Boolean(profile.is_ex_serviceman);

	const degreeTerms = fuzzyDegreeTermsFromProfile(
		profile.degree_title,
		profile.degree_specialization,
		profile.additional_degrees
	);
	const certificationTerms = cleanCertificationTerms(profile.certifications_licenses);
	const categoryColumns = mapProfileToCategoryColumns([
		profile.degree_title,
		profile.degree_specialization,
		...profile.additional_degrees,
		...profile.certifications_licenses,
		...interestKeywords
	]);

	const cleanedInterests = interestKeywords
		.map((k) => k.trim())
		.filter((k) => k.length >= 2)
		.slice(0, 20);

	const boostDisabilityQuota = Boolean(profile.has_disability);
	const boostMinorityQuota = profile.religion === 'non_muslim';
	const boostFemaleQuota = gender === 'female';

	const quotaLabels: string[] = [];
	if (boostDisabilityQuota) quotaLabels.push('Disability quota');
	if (boostMinorityQuota) quotaLabels.push('Minority quota');
	if (boostFemaleQuota) quotaLabels.push('Women quota');
	if (profile.is_ex_serviceman) quotaLabels.push('Ex-Serviceman');
	if (profile.is_govt_servant) quotaLabels.push('Govt Servant');

	const missingRecommendedFields: string[] = [];
	if (!normalizeProfileDomicile(profile.domicile_region)) {
		missingRecommendedFields.push('domicile');
	}

	const degreeParts = [profile.degree_title?.trim(), profile.degree_specialization?.trim()].filter(
		(v, idx, arr): v is string =>
			typeof v === 'string' &&
			v.length > 0 &&
			arr.findIndex((x) => x?.toLowerCase() === v.toLowerCase()) === idx
	);

	const summary: PersonalizedSummary = {
		age: computedAge,
		ageRelaxationYears,
		qualificationLabel:
			mappedQualLevel != null
				? (QUALIFICATION_LEVEL_LABELS[mappedQualLevel] ?? profile.highest_degree)
				: (profile.highest_degree ?? null),
		degreeLabel: degreeParts.length ? degreeParts.join(' · ') : null,
		domicileLabel: getProfileDomicileLabel(profile.domicile_region),
		experienceYears: profile.years_of_experience,
		genderLabel:
			gender === 'male'
				? 'Male'
				: gender === 'female'
					? 'Female'
					: gender === 'transgender'
						? 'Transgender'
						: null,
		quotaLabels,
		interestKeywords: cleanedInterests,
		missingRecommendedFields
	};

	return {
		age: effectiveAge,
		ageRelaxationYears,
		qualificationLevel,
		minQualificationLevel,
		allowSixteenYearMasters,
		excludeBlueCollar,
		gender,
		excludeArmyOfficerOnly,
		boostArmyOfficer,
		yearsOfExperience: profile.years_of_experience,
		degreeTerms,
		categoryColumns,
		interestKeywords: cleanedInterests,
		certificationTerms,
		boostDisabilityQuota,
		boostMinorityQuota,
		boostFemaleQuota,
		summary
	};
}

/**
 * When `personalized` is on and the user is signed in, attach profile-derived eligibility
 * constraints and relevance scoring context.
 * Explicit URL filters (age, qualification, domicile, permanent) override profile defaults.
 * Unsigned personalized requests are cleared cleanly.
 */
export async function applyPersonalizedFilters(
	filters: JobFilters,
	userId: string | null | undefined
): Promise<JobFilters> {
	if (!filters.personalized || !userId) {
		return {
			...filters,
			personalized: false,
			exclude_female_only: false,
			personalized_degree_terms: [],
			personalized_context: null,
			sort: filters.sort === 'relevance' && !filters.q ? 'newest' : filters.sort
		};
	}

	const [profile, interestKeywords] = await Promise.all([
		getProfileById(userId),
		getJobInterestKeywords(userId)
	]);

	if (!profile) {
		return {
			...filters,
			personalized: false,
			exclude_female_only: false,
			personalized_degree_terms: [],
			personalized_context: null,
			sort: filters.sort === 'relevance' ? 'newest' : filters.sort
		};
	}

	const ctx = buildPersonalizedContext(profile, interestKeywords, filters);

	const hasExplicitDomicile =
		filters.domicile_region.length > 0 || filters.domicile.length > 0;
	const profileDomicile = normalizeProfileDomicile(profile.domicile_region);
	const domicile_region =
		!hasExplicitDomicile && profileDomicile ? [profileDomicile] : filters.domicile_region;

	const preferredEmployment = normalizePreferredEmploymentType(profile.preferred_employment_type);
	const permanent_only = filters.permanent_only || preferredEmployment === 'permanent';

	return {
		...filters,
		personalized: true,
		domicile_region,
		permanent_only,
		exclude_female_only: false,
		personalized_degree_terms: [],
		personalized_context: ctx
	};
}
