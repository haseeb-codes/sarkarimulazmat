/**
 * Pakistan government job search query normalization, acronym/synonym expansion,
 * and deterministic natural-language filter intent extraction.
 * Safe for both client and server imports.
 */
import type { DomicileRegionKey } from '$lib/domicile-regions';
import { getDomicileRegionLabel } from '$lib/domicile-regions';
import {
	AGE_FILTER_MAX,
	AGE_FILTER_MIN,
	clampAgeFilter,
	formatGradeFilter,
	type FilterParams
} from '$lib/jobs-utils';

/** Conversational filler words stripped when other meaningful tokens are present. */
const QUERY_FILLER_WORDS = new Set([
	'job',
	'jobs',
	'vacancy',
	'vacancies',
	'post',
	'posts',
	'opening',
	'openings',
	'latest',
	'new',
	'govt',
	'government',
	'sarkari',
	'pakistan',
	'in',
	'for',
	'of',
	'at',
	'the',
	'and',
	'or',
	'with',
	'to',
	'on',
	'from',
	'by',
	'a',
	'an'
]);

/** Bidirectional Pakistan government acronyms, abbreviations, and regional aliases. */
const SYNONYM_MAP: Record<string, readonly string[]> = {
	ldc: ['ldc', 'lower division clerk'],
	udc: ['udc', 'upper division clerk'],
	asi: ['asi', 'assistant sub inspector'],
	si: ['si', 'sub inspector'],
	mo: ['mo', 'medical officer'],
	wmo: ['wmo', 'women medical officer'],
	smo: ['smo', 'senior medical officer'],
	pst: ['pst', 'primary school teacher'],
	est: ['est', 'elementary school teacher'],
	sst: ['sst', 'secondary school teacher'],
	ese: ['ese', 'elementary school educator'],
	sese: ['sese', 'senior elementary school educator'],
	cs: ['cs', 'bscs', 'computer science'],
	bscs: ['bscs', 'computer science'],
	bsse: ['bsse', 'software engineering', 'software engineer'],
	bsit: ['bsit', 'information technology'],
	it: ['it', 'information technology'],
	hr: ['hr', 'hrm', 'human resource'],
	hrm: ['hrm', 'hr', 'human resource'],
	dae: ['dae', 'associate engineer'],
	dit: ['dit', 'diploma in information technology', 'computer'],
	lhv: ['lhv', 'lady health visitor'],
	mlt: ['mlt', 'medical lab technology', 'medical laboratory'],
	dpt: ['dpt', 'physiotherapy', 'physical therapy'],
	bds: ['bds', 'dental', 'dentist'],
	mbbs: ['mbbs', 'medical officer', 'doctor'],
	llb: ['llb', 'law', 'legal'],
	ca: ['ca', 'chartered accountant'],
	acca: ['acca', 'accounting', 'accountant'],
	acma: ['acma', 'icma', 'cost and management'],
	lhr: ['lahore'],
	khi: ['karachi'],
	rwp: ['rawalpindi'],
	isb: ['islamabad', 'ict'],
	ict: ['ict', 'islamabad'],
	fsd: ['faisalabad'],
	psh: ['peshawar'],
	qta: ['quetta'],
	mlt_city: ['multan'],
	kpk: ['kpk', 'kp', 'khyber pakhtunkhwa'],
	kp: ['kp', 'kpk', 'khyber pakhtunkhwa'],
	gb: ['gb', 'gilgit baltistan', 'gilgit'],
	ajk: ['ajk', 'azad kashmir'],
	ppsc: ['ppsc', 'punjab public service commission'],
	fpsc: ['fpsc', 'federal public service commission'],
	spsc: ['spsc', 'sindh public service commission'],
	kppsc: ['kppsc', 'khyber pakhtunkhwa public service commission'],
	bpsc: ['bpsc', 'balochistan public service commission'],
	nts: ['nts', 'national testing service'],
	etea: ['etea', 'educational testing'],
	njp: ['njp', 'national job portal'],
	pts: ['pts', 'pakistan testing service'],
	ots: ['ots', 'open testing service'],
	sts: ['sts', 'siba testing service'],
	ctsp: ['ctsp', 'career testing service'],
	wb: ['world bank'],
	adb: ['asian development bank', 'adb']
};

/** Reverse phrase -> acronym lookup so searching "lower division clerk" also finds "LDC". */
const PHRASE_SYNONYMS: { pattern: RegExp; extras: readonly string[] }[] = [
	{ pattern: /\blower\s+division\s+clerk\b/i, extras: ['ldc'] },
	{ pattern: /\bupper\s+division\s+clerk\b/i, extras: ['udc'] },
	{ pattern: /\bassistant\s+sub\s+inspector\b/i, extras: ['asi'] },
	{ pattern: /\bmedical\s+officer\b/i, extras: ['mo', 'wmo', 'mbbs'] },
	{ pattern: /\bcomputer\s+science\b/i, extras: ['cs', 'bscs'] },
	{ pattern: /\binformation\s+technology\b/i, extras: ['it', 'bsit'] },
	{ pattern: /\bsoftware\s+engineer(?:ing)?\b/i, extras: ['bsse', 'software'] },
	{ pattern: /\bhuman\s+resources?\b/i, extras: ['hr', 'hrm'] },
	{ pattern: /\bprimary\s+school\s+teacher\b/i, extras: ['pst'] },
	{ pattern: /\belementary\s+school\s+teacher\b/i, extras: ['est'] },
	{ pattern: /\bsecondary\s+school\s+teacher\b/i, extras: ['sst'] },
	{ pattern: /\bkhyber\s+pakhtunkhwa\b/i, extras: ['kpk', 'kp'] },
	{ pattern: /\bazad\s+kashmir\b/i, extras: ['ajk'] },
	{ pattern: /\bgilgit[\s-]+baltistan\b/i, extras: ['gb'] }
];

const PORTAL_PATTERNS: { pattern: RegExp; label: string }[] = [
	{ pattern: /\b(?:ppsc|punjab\s+public\s+service\s+commission)\b/i, label: 'PPSC' },
	{ pattern: /\b(?:fpsc|federal\s+public\s+service\s+commission)\b/i, label: 'FPSC' },
	{ pattern: /\b(?:spsc|sindh\s+public\s+service\s+commission)\b/i, label: 'SPSC' },
	{ pattern: /\b(?:nts|national\s+testing\s+service)\b/i, label: 'NTS' },
	{ pattern: /\b(?:etea)\b/i, label: 'ETEA' },
	{ pattern: /\b(?:njp|national\s+job\s+portal)\b/i, label: 'National Jobs Portal' },
	{ pattern: /\b(?:pts|pakistan\s+testing\s+service)\b/i, label: 'PTS' },
	{ pattern: /\b(?:ots|open\s+testing\s+service)\b/i, label: 'OTS' },
	{ pattern: /\b(?:sts|siba\s+testing\s+service)\b/i, label: 'STS' },
	{ pattern: /\b(?:ctsp)\b/i, label: 'CTSP' }
];

const DOMICILE_PATTERNS: { pattern: RegExp; key: Exclude<DomicileRegionKey, 'any'> }[] = [
	{ pattern: /\bsindh[\s-]+urban\b/i, key: 'sindh_urban' },
	{ pattern: /\bsindh[\s-]+rural\b/i, key: 'sindh_rural' },
	{ pattern: /\bpunjab\b/i, key: 'punjab' },
	{ pattern: /\bsindh\b/i, key: 'sindh' },
	{ pattern: /\b(?:kpk|kp|khyber\s+pakhtunkhwa)\b/i, key: 'kpk' },
	{ pattern: /\bbalochistan\b/i, key: 'balochistan' },
	{ pattern: /\b(?:islamabad|ict|isb)\b/i, key: 'ict' },
	{ pattern: /\b(?:ajk|azad\s+kashmir)\b/i, key: 'ajk' },
	{ pattern: /\b(?:gb|gilgit[\s-]+baltistan)\b/i, key: 'gb' },
	{ pattern: /\bfata\b/i, key: 'fata' }
];

export type ExpandedSearchQuery = {
	raw: string;
	/** Meaningful tokens with conversational filler words removed (falls back to raw tokens). */
	coreTokens: string[];
	/** Each element is an OR-group of synonym alternatives; groups are AND-ed together. */
	tokenGroups: string[][];
	/** Safe PostgreSQL `to_tsquery('english', ...)` expression, or null if no tokens. */
	tsQuery: string | null;
	/** Normalized BPS grade if mentioned (e.g. `BPS-17`). */
	normalizedGrade: string | null;
};

export type SmartSearchIntent = {
	/** Structured filter patch inferred from the query. */
	patch: Partial<FilterParams>;
	/** Human-readable labels for the detected structured filters (for UI suggestion chip). */
	labels: string[];
	/** Remaining free-text query after stripping detected structured filters. */
	remainingQuery: string | null;
	/** Detected single fields for direct SQL matching even before clicking Apply. */
	grade: string | null;
	domicileRegion: Exclude<DomicileRegionKey, 'any'> | null;
	portal: string | null;
	permanentOnly: boolean;
	womenOnly: boolean;
	age: number | null;
};

function sanitizeTsToken(raw: string): string {
	return raw.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function phraseToTsExpr(phrase: string): string | null {
	const bpsMatch = /^(?:bps|bs)[\s-]*(\d{1,2})$/i.exec(phrase.trim());
	if (bpsMatch) {
		const rawNum = bpsMatch[1]!;
		const padded = String(Number(rawNum)).padStart(2, '0');
		const unpadded = String(Number(rawNum));
		const variants = new Set([
			`(bps <-> ${padded})`,
			`(bps <-> ${unpadded})`,
			`(bs <-> ${padded})`,
			`(bs <-> ${unpadded})`
		]);
		return `(${[...variants].join(' | ')})`;
	}
	const words = phrase
		.toLowerCase()
		.replace(/[^a-z0-9\s]+/g, ' ')
		.split(/\s+/)
		.map(sanitizeTsToken)
		.filter((w) => w.length >= 2);
	if (!words.length) return null;
	return words.length === 1 ? words[0]! : `(${words.join(' & ')})`;
}

/**
 * Normalize a free-text search query, expand Pakistan govt acronyms/synonyms,
 * and build a syntax-safe Postgres `tsquery` where each concept is AND-ed and
 * its synonyms are OR-ed.
 */
export function expandSearchQuery(rawQuery: string): ExpandedSearchQuery {
	const raw = rawQuery.trim();
	if (!raw) {
		return {
			raw: '',
			coreTokens: [],
			tokenGroups: [],
			tsQuery: null,
			normalizedGrade: null
		};
	}

	// Normalize BPS / BS grade expressions like "bps 17", "bs-17", "grade 17" -> "BPS-17"
	let normalizedGrade: string | null = null;
	const normalized = raw.replace(/\b(?:bps|bs|grade)[\s-]*(\d{1,2})\b/gi, (_, num: string) => {
		const n = Number(num);
		if (n >= 1 && n <= 22) {
			normalizedGrade = `BPS-${String(n).padStart(2, '0')}`;
			return normalizedGrade;
		}
		return _;
	});

	const rawTokens = normalized
		.split(/[\s,]+/)
		.map((t) => t.trim())
		.filter(Boolean);

	const filteredTokens = rawTokens.filter((t) => !QUERY_FILLER_WORDS.has(t.toLowerCase()));
	const coreTokens = (filteredTokens.length ? filteredTokens : rawTokens).slice(0, 8);

	const tokenGroups: string[][] = [];
	for (const token of coreTokens) {
		const lower = token.toLowerCase();
		const bpsMatch = /^bps-(\d{2})$/i.exec(token);
		if (bpsMatch) {
			const n = Number(bpsMatch[1]);
			tokenGroups.push([
				`BPS-${bpsMatch[1]}`,
				`BPS-${n}`,
				`BS-${bpsMatch[1]}`,
				`BS-${n}`
			]);
			continue;
		}

		const syns = SYNONYM_MAP[lower];
		if (syns) {
			tokenGroups.push([...new Set([token, ...syns])]);
		} else {
			tokenGroups.push([token]);
		}
	}

	// Build AND-of-ORs tsquery
	const tsGroupExprs: string[] = [];
	for (const group of tokenGroups) {
		const altExprs = new Set<string>();
		for (const alt of group) {
			const expr = phraseToTsExpr(alt);
			if (expr) altExprs.add(expr);
		}
		if (altExprs.size === 1) {
			tsGroupExprs.push([...altExprs][0]!);
		} else if (altExprs.size > 1) {
			tsGroupExprs.push(`(${[...altExprs].join(' | ')})`);
		}
	}

	// Also OR any reverse phrase acronym match (e.g. "lower division clerk" -> also match "ldc")
	let tsQuery = tsGroupExprs.length ? tsGroupExprs.join(' & ') : null;
	if (tsQuery) {
		const extraOrs: string[] = [];
		for (const rule of PHRASE_SYNONYMS) {
			if (rule.pattern.test(raw)) {
				for (const extra of rule.extras) {
					const expr = phraseToTsExpr(extra);
					if (expr) extraOrs.push(expr);
				}
			}
		}
		if (extraOrs.length && coreTokens.length <= 4) {
			tsQuery = `(${tsQuery}) | ${extraOrs.join(' | ')}`;
		}
	}

	return {
		raw,
		coreTokens,
		tokenGroups,
		tsQuery,
		normalizedGrade
	};
}

/**
 * Deterministically detect structured filter intents inside a natural-language search query
 * (e.g. "punjab bps 17 permanent computer science", "female nurse under 30").
 */
export function parseSmartSearchQuery(rawQuery: string | null | undefined): SmartSearchIntent | null {
	const raw = rawQuery?.trim();
	if (!raw) return null;

	let working = raw;
	const patch: Partial<FilterParams> = {};
	const labels: string[] = [];

	let grade: string | null = null;
	let domicileRegion: Exclude<DomicileRegionKey, 'any'> | null = null;
	let portal: string | null = null;
	let permanentOnly = false;
	let womenOnly = false;
	let age: number | null = null;

	// 1. BPS grade (e.g. "bps 17", "bs-16", "grade 14")
	const gradeRe = /\b(?:bps|bs|grade)[\s-]*(\d{1,2})\b/i;
	const gradeMatch = gradeRe.exec(working);
	if (gradeMatch) {
		const n = Number(gradeMatch[1]);
		if (n >= 1 && n <= 22) {
			grade = `BPS-${String(n).padStart(2, '0')}`;
			patch.grade = grade;
			labels.push(formatGradeFilter(grade) ?? grade);
			working = working.replace(gradeRe, ' ');
		}
	}

	// 2. Age ("under 30", "age 28", "below 35")
	const ageRe = /\b(?:age|under|below)\s+(\d{2})\b/i;
	const ageMatch = ageRe.exec(working);
	if (ageMatch) {
		const n = Number(ageMatch[1]);
		if (n >= AGE_FILTER_MIN && n <= AGE_FILTER_MAX) {
			age = clampAgeFilter(n);
			patch.age = age;
			labels.push(`Age ${age}`);
			working = working.replace(ageRe, ' ');
		}
	}

	// 3. Portal (PPSC, FPSC, NTS, ETEA, etc.)
	for (const entry of PORTAL_PATTERNS) {
		if (entry.pattern.test(working)) {
			portal = entry.label;
			patch.portal = entry.label;
			labels.push(entry.label);
			working = working.replace(entry.pattern, ' ');
			break;
		}
	}

	// 4. Domicile region (Punjab, Sindh, KPK, Balochistan, Islamabad/ICT, AJK, GB, FATA)
	for (const entry of DOMICILE_PATTERNS) {
		if (entry.pattern.test(working)) {
			domicileRegion = entry.key;
			patch.domicile_region = [entry.key];
			patch.domicile = [];
			labels.push(getDomicileRegionLabel(entry.key));
			working = working.replace(entry.pattern, ' ');
			break;
		}
	}

	// 5. Permanent / Regular
	const permRe = /\b(?:permanent|regular)\b/i;
	if (permRe.test(working)) {
		permanentOnly = true;
		patch.permanent_only = true;
		labels.push('Regular');
		working = working.replace(permRe, ' ');
	}

	// 6. Women / Female
	const womenRe = /\b(?:female|females|women|woman|ladies)\b/i;
	if (womenRe.test(working)) {
		womenOnly = true;
		patch.women_only = true;
		labels.push('Women');
		working = working.replace(womenRe, ' ');
	}

	if (!labels.length) return null;

	// Strip leftover filler words from remaining query
	const remainingTokens = working
		.split(/\s+/)
		.map((t) => t.trim())
		.filter((t) => t.length > 0 && !QUERY_FILLER_WORDS.has(t.toLowerCase()));
	const remainingQuery = remainingTokens.length ? remainingTokens.join(' ') : null;
	patch.q = remainingQuery;

	return {
		patch,
		labels,
		remainingQuery,
		grade,
		domicileRegion,
		portal,
		permanentOnly,
		womenOnly,
		age
	};
}
