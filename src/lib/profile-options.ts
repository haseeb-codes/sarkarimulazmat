/**
 * Shared profile options, qualification level mapping, and personalized match summary types.
 * Safe for both client and server imports.
 */
import { DOMICILE_REGIONS, getDomicileRegion, type DomicileRegionKey } from '$lib/domicile-regions';
import { QUALIFICATION_LEVEL_LABELS } from '$lib/jobs-utils';

export type ProfileDomicileKey = Exclude<DomicileRegionKey, 'any'>;

const PROFILE_DOMICILE_LABELS: Record<ProfileDomicileKey, string> = {
	punjab: 'Punjab',
	sindh_urban: 'Sindh (Urban)',
	sindh_rural: 'Sindh (Rural)',
	sindh: 'Sindh (General)',
	kpk: 'Khyber Pakhtunkhwa (KPK)',
	balochistan: 'Balochistan',
	ict: 'Islamabad (ICT)',
	ajk: 'Azad Kashmir (AJK)',
	gb: 'Gilgit-Baltistan (GB)',
	fata: 'Ex-FATA'
};

export const PROFILE_DOMICILE_OPTIONS: { value: ProfileDomicileKey; label: string }[] =
	DOMICILE_REGIONS.filter((region): region is Exclude<(typeof DOMICILE_REGIONS)[number], { key: 'any' }> =>
		region.key !== 'any'
	).map((region) => ({
		value: region.key,
		label: PROFILE_DOMICILE_LABELS[region.key] ?? region.label
	}));

export function normalizeProfileDomicile(value: string | null | undefined): ProfileDomicileKey | null {
	if (!value) return null;
	const region = getDomicileRegion(value);
	if (!region || region.key === 'any') return null;
	return region.key;
}

export function getProfileDomicileLabel(value: string | null | undefined): string | null {
	const key = normalizeProfileDomicile(value);
	if (!key) return null;
	return PROFILE_DOMICILE_LABELS[key] ?? getDomicileRegion(key)?.label ?? key;
}

/** Canonical education levels aligned with JobPostings.qualification_level (0–7). */
export const PROFILE_EDUCATION_LEVELS: { level: number; value: string; label: string }[] = [
	{ level: 0, value: QUALIFICATION_LEVEL_LABELS[0]!, label: 'Literate' },
	{ level: 1, value: QUALIFICATION_LEVEL_LABELS[1]!, label: 'Primary (5th)' },
	{ level: 2, value: QUALIFICATION_LEVEL_LABELS[2]!, label: 'Middle (8th)' },
	{ level: 3, value: QUALIFICATION_LEVEL_LABELS[3]!, label: 'Matric / SSC' },
	{
		level: 4,
		value: QUALIFICATION_LEVEL_LABELS[4]!,
		label: 'Intermediate / FA / FSc / DAE / Diploma'
	},
	{
		level: 5,
		value: QUALIFICATION_LEVEL_LABELS[5]!,
		label: "Bachelor's / BS / Graduation (14–16 yrs)"
	},
	{
		level: 6,
		value: QUALIFICATION_LEVEL_LABELS[6]!,
		label: "Master's / MS / M.Phil (16–18 yrs)"
	},
	{ level: 7, value: QUALIFICATION_LEVEL_LABELS[7]!, label: 'PhD / Doctorate / FCPS' }
];

export const EXPERIENCE_YEARS_MIN = 0;
export const EXPERIENCE_YEARS_MAX = 50;

export const PREFERRED_EMPLOYMENT_OPTIONS = [
	{ value: '', label: 'Any (Regular & Contract)' },
	{ value: 'permanent', label: 'Regular / Permanent only' }
] as const;

export type PreferredEmploymentType = 'permanent' | null;

export function normalizePreferredEmploymentType(
	value: string | null | undefined
): PreferredEmploymentType {
	const key = value?.trim().toLowerCase();
	if (key === 'permanent' || key === 'regular') return 'permanent';
	return null;
}

/** Curated suggestions for licenses / registrations / certifications in Pakistan govt jobs. */
export const COMMON_CERTIFICATIONS_LICENSES = [
	'PEC Registration',
	'PMDC Registration',
	'PNC Registration',
	'Pharmacy Council Registration',
	'Bar Council License',
	'LTV Driving License',
	'HTV Driving License',
	'DIT (Diploma in IT)',
	'Shorthand & Typing',
	'MS Office / Computer Literacy',
	'ACCA',
	'CA / CAF',
	'ACMA / ICMA',
	'B.Ed',
	'M.Ed',
	'First Aid / Paramedical Diploma'
] as const;

/** Curated suggestions for additional qualifications often paired in Pakistan govt recruitment. */
export const COMMON_ADDITIONAL_DEGREES = [
	'B.Ed',
	'M.Ed',
	'LLB',
	'DAE',
	'DIT',
	'MBA',
	'MPA',
	'FCPS',
	'MCPS',
	'PGD',
	'M.Phil / MS',
	'Diploma in Nursing / LHV'
] as const;

/**
 * Map a user's `highest_degree` (canonical label OR legacy JobPostings `education_level` string)
 * plus optional `degree_title` to the numeric `JobPostings.qualification_level` scale (0–7).
 */
export function educationStringToQualificationLevel(
	highestDegree: string | null | undefined,
	degreeTitle?: string | null | undefined
): number | null {
	const check = (raw: string | null | undefined): number | null => {
		const s = raw?.trim().toLowerCase();
		if (!s) return null;

		// Level 7: PhD / Doctorate / FCPS
		if (/\b(ph\.?\s*d|doctorate|doctoral|post[\s-]?doc|fcps)\b/.test(s)) return 7;

		// Level 6: Master's / MS / M.Phil / MBA / M.Sc / MA / M.Com / MPA / LLM / M.Ed / 18 years
		if (
			/\b(masters?|master's|m\.?\s*phil|m\.?\s*s|m\.?\s*sc|m\.?\s*a|mba|m\.?\s*com|mcom|mpa|mph|ll\.?\s*m|m\.?\s*ed|mcs|mit|msit|msn|post[\s-]?grad(?:uate)?|postgraduate|18\s*years?)\b/.test(
				s
			)
		) {
			return 6;
		}

		// Level 5: Bachelor's / Graduation / BS / BA / BSc / BE / MBBS / BDS / DPT / Pharm-D / LLB / 14–16 years
		if (
			/\b(bachelors?|bachelor's|graduat(?:e|es|ion)|b\.?\s*s|bscs|bsse|bsit|bsn|b\.?\s*sc|b\.?\s*a|b\.?\s*e|b\.?\s*tech|bba|b\.?\s*com|bcom|mbbs|bds|dpt|pharm[\s-]?d|b[\s-]?pharm|ll\.?\s*b|b\.?\s*ed|dvm|b\.?\s*arch|16\s*years?|14\s*years?)\b/.test(
				s
			)
		) {
			return 5;
		}

		// Level 4: Intermediate / FA / FSc / ICS / I.Com / HSSC / DAE / Diploma / ADP / 12 years
		if (
			/\b(intermediate|inter|f\.?\s*a|f\.?\s*sc|ics|i\.?\s*com|hssc|dae|diploma|associate|adp|a[\s-]?level|lhv|midwifery|12\s*years?)\b/.test(
				s
			)
		) {
			return 4;
		}

		// Level 3: Matric / SSC / O-Level / 10 years
		if (/\b(matric(?:ulation)?|ssc|secondary\s+school|o[\s-]?level|10\s*years?)\b/.test(s)) {
			return 3;
		}

		// Level 2: Middle / 8th
		if (/\b(middle|8th)\b/.test(s)) return 2;

		// Level 1: Primary / 5th
		if (/\b(primary|5th)\b/.test(s)) return 1;

		// Level 0: Literate / Under Primary
		if (/\b(literate|under[\s-]?primary|non[\s-]?formal|illiterate)\b/.test(s)) return 0;

		return null;
	};

	const primary = check(highestDegree);
	if (primary != null) return primary;
	return check(degreeTitle);
}

/**
 * True when a Bachelor's holder has a 4- or 5-year HEC 16-year-equivalent degree
 * (BS, BE, MBBS, BDS, DPT, Pharm-D, LLB, DVM, B.Arch, BSCS/BSSE/BSIT/BSN).
 * In Pakistan govt recruitment, 16-year BS/professional degrees qualify for 16-year Master's posts.
 */
export function isSixteenYearBachelorsDegree(
	degreeTitle: string | null | undefined,
	highestDegree?: string | null | undefined
): boolean {
	const combined = `${highestDegree ?? ''} ${degreeTitle ?? ''}`.trim().toLowerCase();
	if (!combined) return false;
	return /\b(b\.?\s*s\.?\b|bscs|bsse|bsit|bsn|bsaf|bsce|bsmt|b\.?\s*e\.?\b|b\.?\s*tech|b\.?\s*arch|mbbs|bds|dpt|pharm[\s-]?d|b[\s-]?pharm|dvm|ll\.?\s*b|bba\s*\(?hons|16\s*years?)\b/.test(
		combined
	);
}

/** Summary of active personalized profile criteria shown in the browse UI. */
export type PersonalizedSummary = {
	age: number | null;
	ageRelaxationYears: number;
	qualificationLabel: string | null;
	degreeLabel: string | null;
	domicileLabel: string | null;
	experienceYears: number | null;
	genderLabel: string | null;
	quotaLabels: string[];
	interestKeywords: string[];
	missingRecommendedFields: string[];
};
