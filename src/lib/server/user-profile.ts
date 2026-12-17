import { query, execute, transaction } from '$lib/server/db';
import {
	DEFAULT_PROFILE_RELIGION,
	PROFILE_RELIGIONS,
	type ProfileReligion
} from '$lib/profile-quota';
import {
	EXPERIENCE_YEARS_MAX,
	EXPERIENCE_YEARS_MIN,
	normalizePreferredEmploymentType,
	normalizeProfileDomicile,
	PROFILE_EDUCATION_LEVELS,
	type PreferredEmploymentType,
	type ProfileDomicileKey
} from '$lib/profile-options';

export const PROFILE_GENDERS = [
	{ value: 'male', label: 'Male' },
	{ value: 'female', label: 'Female' },
	{ value: 'transgender', label: 'Transgender' }
] as const;

export type ProfileGender = (typeof PROFILE_GENDERS)[number]['value'];
export type OnboardingStage = 1 | 2 | 3;

export type UserProfileRecord = {
	id: string;
	google_sub: string;
	email: string;
	name: string | null;
	image: string | null;
	date_of_birth: Date | null;
	highest_degree: string | null;
	degree_title: string | null;
	degree_specialization: string | null;
	graduation_date: Date | null;
	gender: string | null;
	whatsapp_number: string | null;
	religion: string;
	has_disability: boolean;
	domicile_region: string | null;
	years_of_experience: number;
	additional_degrees: string[];
	certifications_licenses: string[];
	is_ex_serviceman: boolean;
	is_govt_servant: boolean;
	preferred_employment_type: string | null;
	email_subscribed: boolean;
	consent_given_at: Date | null;
};

const LEGACY_PROFILE_COLUMNS = `
	id, google_sub, email, name, image, date_of_birth, highest_degree,
	degree_title, degree_specialization, graduation_date, gender, whatsapp_number,
	religion, has_disability, email_subscribed, consent_given_at
`;

const EXTENDED_PROFILE_COLUMNS = `
	${LEGACY_PROFILE_COLUMNS},
	domicile_region, years_of_experience, additional_degrees, certifications_licenses,
	is_ex_serviceman, is_govt_servant, preferred_employment_type
`;

const EXTENDED_COLUMN_NAMES = new Set([
	'domicile_region',
	'years_of_experience',
	'additional_degrees',
	'certifications_licenses',
	'is_ex_serviceman',
	'is_govt_servant',
	'preferred_employment_type'
]);

const MAX_DEGREE_FIELD_LENGTH = 120;
const MIN_WHATSAPP_DIGITS = 10;
const MAX_WHATSAPP_DIGITS = 15;
const MAX_KEYWORD_LENGTH = 80;
const MAX_KEYWORDS = 20;
const MAX_LIST_ITEM_LENGTH = 80;
const MAX_ADDITIONAL_DEGREES = 10;
const MAX_CERTIFICATIONS = 15;

function isUndefinedColumnError(err: unknown): boolean {
	return (
		typeof err === 'object' &&
		err !== null &&
		'code' in err &&
		(err as { code?: unknown }).code === '42703'
	);
}

function hydrateProfileRow(row: Partial<UserProfileRecord> & Pick<UserProfileRecord, 'id' | 'google_sub' | 'email'>): UserProfileRecord {
	return {
		id: row.id,
		google_sub: row.google_sub,
		email: row.email,
		name: row.name ?? null,
		image: row.image ?? null,
		date_of_birth: row.date_of_birth ?? null,
		highest_degree: row.highest_degree ?? null,
		degree_title: row.degree_title ?? null,
		degree_specialization: row.degree_specialization ?? null,
		graduation_date: row.graduation_date ?? null,
		gender: row.gender ?? null,
		whatsapp_number: row.whatsapp_number ?? null,
		religion: row.religion ?? DEFAULT_PROFILE_RELIGION,
		has_disability: Boolean(row.has_disability),
		domicile_region: row.domicile_region ?? null,
		years_of_experience:
			typeof row.years_of_experience === 'number' && Number.isFinite(row.years_of_experience)
				? Math.max(0, Math.min(EXPERIENCE_YEARS_MAX, Math.round(row.years_of_experience)))
				: 0,
		additional_degrees: Array.isArray(row.additional_degrees)
			? row.additional_degrees.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
			: [],
		certifications_licenses: Array.isArray(row.certifications_licenses)
			? row.certifications_licenses.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
			: [],
		is_ex_serviceman: Boolean(row.is_ex_serviceman),
		is_govt_servant: Boolean(row.is_govt_servant),
		preferred_employment_type: row.preferred_employment_type ?? null,
		email_subscribed: Boolean(row.email_subscribed),
		consent_given_at: row.consent_given_at ?? null
	};
}

export function isStage1Complete(
	profile: Pick<UserProfileRecord, 'date_of_birth' | 'gender' | 'whatsapp_number'>
): boolean {
	return Boolean(profile.date_of_birth && profile.gender && profile.whatsapp_number);
}

export function isStage2Complete(
	profile: Pick<UserProfileRecord, 'highest_degree' | 'degree_title'>
): boolean {
	return Boolean(profile.highest_degree && profile.degree_title);
}

export function isProfileFieldsComplete(profile: UserProfileRecord): boolean {
	return (
		isStage1Complete(profile) &&
		isStage2Complete(profile) &&
		Boolean(profile.consent_given_at)
	);
}

export function getOnboardingStage(profile: UserProfileRecord | null): OnboardingStage {
	if (!profile || !isStage1Complete(profile)) return 1;
	if (!isStage2Complete(profile)) return 2;
	return 3;
}

export async function getJobInterestKeywords(userId: string): Promise<string[]> {
	const rows = await query<{ keyword: string }>(
		`SELECT keyword FROM user_job_interests
		 WHERE user_id = $1
		 ORDER BY created_at ASC`,
		[userId]
	);
	return rows.map((row) => row.keyword);
}

export async function isProfileComplete(userId: string): Promise<boolean> {
	const profile = await getProfileById(userId);
	if (!profile || !isProfileFieldsComplete(profile)) return false;

	const rows = await query<{ count: number }>(
		`SELECT COUNT(*)::int AS count FROM user_job_interests WHERE user_id = $1`,
		[userId]
	);
	return Number(rows[0]?.count ?? 0) > 0;
}

export async function getProfileById(id: string): Promise<UserProfileRecord | null> {
	try {
		const rows = await query<UserProfileRecord>(
			`SELECT ${EXTENDED_PROFILE_COLUMNS} FROM user_profiles WHERE id = $1`,
			[id]
		);
		return rows[0] ? hydrateProfileRow(rows[0]) : null;
	} catch (err) {
		if (!isUndefinedColumnError(err)) throw err;
		const rows = await query<UserProfileRecord>(
			`SELECT ${LEGACY_PROFILE_COLUMNS} FROM user_profiles WHERE id = $1`,
			[id]
		);
		return rows[0] ? hydrateProfileRow(rows[0]) : null;
	}
}

export async function ensureUserProfile(data: {
	googleSub: string;
	email: string;
	name?: string | null;
	image?: string | null;
}): Promise<UserProfileRecord> {
	const id = crypto.randomUUID();
	const params = [
		id,
		data.googleSub,
		data.email,
		data.name ?? null,
		data.image ?? null,
		DEFAULT_PROFILE_RELIGION
	];

	const runInsert = (columns: string) =>
		query<UserProfileRecord>(
			`INSERT INTO user_profiles (
				id, google_sub, email, name, image, religion, has_disability, email_subscribed,
				created_at, updated_at
			) VALUES (
				$1, $2, $3, $4, $5, $6, false, false, NOW(), NOW()
			)
			ON CONFLICT (google_sub) DO UPDATE SET
				email = EXCLUDED.email,
				name = COALESCE(EXCLUDED.name, user_profiles.name),
				image = COALESCE(EXCLUDED.image, user_profiles.image),
				updated_at = NOW()
			RETURNING ${columns}`,
			params
		);

	try {
		const rows = await runInsert(EXTENDED_PROFILE_COLUMNS);
		return hydrateProfileRow(rows[0]!);
	} catch (err) {
		if (!isUndefinedColumnError(err)) throw err;
		const rows = await runInsert(LEGACY_PROFILE_COLUMNS);
		return hydrateProfileRow(rows[0]!);
	}
}

/** Attach anonymous visitor activity to a signed-in user (no-op if already linked). */
export async function linkVisitorToUser(visitorId: string, userId: string): Promise<void> {
	const rows = await query<{ user_id: string | null }>(
		`SELECT user_id FROM visitors WHERE id = $1`,
		[visitorId]
	);
	const visitor = rows[0];
	if (!visitor || visitor.user_id === userId) return;

	await transaction(async () => {
		await execute(`UPDATE visitors SET user_id = $2 WHERE id = $1`, [visitorId, userId]);
		await execute(
			`UPDATE saved_searches SET user_id = $2 WHERE visitor_id = $1 AND user_id IS NULL`,
			[visitorId, userId]
		);
		await execute(
			`UPDATE search_logs SET user_id = $2 WHERE visitor_id = $1 AND user_id IS NULL`,
			[visitorId, userId]
		);
	});
}

function parseDateOnly(value: string): Date | null {
	const trimmed = value.trim();
	if (!trimmed) return null;
	const date = new Date(`${trimmed}T00:00:00.000Z`);
	return Number.isNaN(date.getTime()) ? null : date;
}

function normalizeWhatsappNumber(value: string): string | null {
	const trimmed = value.trim();
	if (!trimmed) return null;

	const digits = trimmed.replace(/\D/g, '');
	if (digits.length < MIN_WHATSAPP_DIGITS || digits.length > MAX_WHATSAPP_DIGITS) {
		return null;
	}

	return digits;
}

function validateDateOfBirth(dateOfBirth: Date | null): { ok: true } | { ok: false; error: string } {
	if (!dateOfBirth) {
		return { ok: false, error: 'Please enter your date of birth.' };
	}

	const now = new Date();
	const minBirth = new Date(`${now.getUTCFullYear() - 80}-01-01T00:00:00.000Z`);
	const maxBirth = new Date(`${now.getUTCFullYear() - 16}-12-31T00:00:00.000Z`);

	if (dateOfBirth < minBirth || dateOfBirth > maxBirth) {
		return { ok: false, error: 'Please enter a valid date of birth (age 16–80).' };
	}

	return { ok: true };
}

export function parseProfileStringList(rawItems: string[]): string[] {
	const seen = new Set<string>();
	const items: string[] = [];

	for (const raw of rawItems) {
		const trimmed = raw.trim();
		if (!trimmed) continue;

		const key = trimmed.toLowerCase();
		if (seen.has(key)) continue;

		seen.add(key);
		items.push(trimmed);
	}

	return items;
}

function parseYearsOfExperience(value: string | number | null | undefined): number | null {
	if (value == null || value === '') return 0;
	const n = typeof value === 'number' ? value : Number.parseInt(String(value).trim(), 10);
	if (!Number.isFinite(n)) return null;
	const rounded = Math.round(n);
	if (rounded < EXPERIENCE_YEARS_MIN || rounded > EXPERIENCE_YEARS_MAX) return null;
	return rounded;
}

export function validateStage1Fields(fields: {
	dateOfBirth: string;
	gender: string;
	whatsappNumber: string;
	religion: string;
	hasDisability: boolean;
	domicileRegion?: string | null;
	requireDomicile?: boolean;
	isExServiceman?: boolean;
	isGovtServant?: boolean;
}):
	| {
			ok: true;
			data: {
				dateOfBirth: Date;
				gender: ProfileGender;
				whatsappNumber: string;
				religion: ProfileReligion;
				hasDisability: boolean;
				domicileRegion: ProfileDomicileKey | null;
				isExServiceman: boolean;
				isGovtServant: boolean;
			};
	  }
	| { ok: false; error: string } {
	const dateOfBirth = parseDateOnly(fields.dateOfBirth);
	const gender = fields.gender.trim() as ProfileGender;
	const whatsappNumber = normalizeWhatsappNumber(fields.whatsappNumber);
	const religion = fields.religion.trim() as ProfileReligion;
	const rawDomicile = fields.domicileRegion?.trim() ?? '';
	const domicileRegion = rawDomicile ? normalizeProfileDomicile(rawDomicile) : null;

	if (!gender) {
		return { ok: false, error: 'Please select your gender.' };
	}

	if (!whatsappNumber) {
		return { ok: false, error: 'Please enter a valid WhatsApp number (10–15 digits).' };
	}

	if (!PROFILE_RELIGIONS.some((option) => option.value === religion)) {
		return { ok: false, error: 'Please choose a valid religion option.' };
	}

	if (!PROFILE_GENDERS.some((g) => g.value === gender)) {
		return { ok: false, error: 'Please choose a valid gender option.' };
	}

	if (rawDomicile && !domicileRegion) {
		return { ok: false, error: 'Please choose a valid domicile region.' };
	}

	if (fields.requireDomicile && !domicileRegion) {
		return { ok: false, error: 'Please select your domicile region.' };
	}

	const dobCheck = validateDateOfBirth(dateOfBirth);
	if (!dobCheck.ok) return dobCheck;

	return {
		ok: true,
		data: {
			dateOfBirth: dateOfBirth!,
			gender,
			whatsappNumber,
			religion,
			hasDisability: fields.hasDisability,
			domicileRegion,
			isExServiceman: Boolean(fields.isExServiceman),
			isGovtServant: Boolean(fields.isGovtServant)
		}
	};
}

export function validateStage2Fields(fields: {
	highestDegree: string;
	degreeTitle: string;
	degreeSpecialization: string;
	allowedEducationLevels: string[];
	yearsOfExperience?: string | number | null;
	additionalDegrees?: string[];
	certificationsLicenses?: string[];
	preferredEmploymentType?: string | null;
}):
	| {
			ok: true;
			data: {
				highestDegree: string;
				degreeTitle: string;
				degreeSpecialization: string | null;
				yearsOfExperience: number;
				additionalDegrees: string[];
				certificationsLicenses: string[];
				preferredEmploymentType: PreferredEmploymentType;
			};
	  }
	| { ok: false; error: string } {
	const highestDegree = fields.highestDegree.trim();
	const degreeTitle = fields.degreeTitle.trim();
	const degreeSpecialization = fields.degreeSpecialization.trim();

	if (!highestDegree || !degreeTitle) {
		return { ok: false, error: 'Please fill in all required fields.' };
	}

	if (degreeTitle.length > MAX_DEGREE_FIELD_LENGTH) {
		return { ok: false, error: 'Qualification degree is too long.' };
	}

	if (degreeSpecialization.length > MAX_DEGREE_FIELD_LENGTH) {
		return { ok: false, error: 'Qualification specialization is too long.' };
	}

	const canonicalAllowed = new Set(PROFILE_EDUCATION_LEVELS.map((item) => item.value));
	if (!canonicalAllowed.has(highestDegree) && !fields.allowedEducationLevels.includes(highestDegree)) {
		return { ok: false, error: 'Please choose a valid qualification level.' };
	}

	const yearsOfExperience = parseYearsOfExperience(fields.yearsOfExperience);
	if (yearsOfExperience == null) {
		return {
			ok: false,
			error: `Years of experience must be between ${EXPERIENCE_YEARS_MIN} and ${EXPERIENCE_YEARS_MAX}.`
		};
	}

	const additionalDegrees = parseProfileStringList(fields.additionalDegrees ?? []);
	if (additionalDegrees.length > MAX_ADDITIONAL_DEGREES) {
		return { ok: false, error: `You can add up to ${MAX_ADDITIONAL_DEGREES} additional degrees.` };
	}
	for (const item of additionalDegrees) {
		if (item.length > MAX_LIST_ITEM_LENGTH) {
			return {
				ok: false,
				error: `Each additional degree must be ${MAX_LIST_ITEM_LENGTH} characters or fewer.`
			};
		}
	}

	const certificationsLicenses = parseProfileStringList(fields.certificationsLicenses ?? []);
	if (certificationsLicenses.length > MAX_CERTIFICATIONS) {
		return {
			ok: false,
			error: `You can add up to ${MAX_CERTIFICATIONS} certifications or licenses.`
		};
	}
	for (const item of certificationsLicenses) {
		if (item.length > MAX_LIST_ITEM_LENGTH) {
			return {
				ok: false,
				error: `Each certification or license must be ${MAX_LIST_ITEM_LENGTH} characters or fewer.`
			};
		}
	}

	const preferredEmploymentType = normalizePreferredEmploymentType(fields.preferredEmploymentType);

	return {
		ok: true,
		data: {
			highestDegree,
			degreeTitle,
			degreeSpecialization: degreeSpecialization || null,
			yearsOfExperience,
			additionalDegrees,
			certificationsLicenses,
			preferredEmploymentType
		}
	};
}

export function parseJobInterestKeywords(rawKeywords: string[]): string[] {
	return parseProfileStringList(rawKeywords);
}

export function validateStage3Fields(fields: {
	keywords: string[];
	consent: boolean;
}):
	| { ok: true; data: { keywords: string[] } }
	| { ok: false; error: string } {
	const keywords = parseJobInterestKeywords(fields.keywords);

	if (keywords.length === 0) {
		return { ok: false, error: 'Please add at least one job interest keyword.' };
	}

	if (keywords.length > MAX_KEYWORDS) {
		return { ok: false, error: `You can add up to ${MAX_KEYWORDS} keywords.` };
	}

	for (const keyword of keywords) {
		if (keyword.length > MAX_KEYWORD_LENGTH) {
			return {
				ok: false,
				error: `Each keyword must be ${MAX_KEYWORD_LENGTH} characters or fewer.`
			};
		}
	}

	if (!fields.consent) {
		return {
			ok: false,
			error: 'Please consent to storing your profile and receiving job-match emails.'
		};
	}

	return { ok: true, data: { keywords } };
}

/** Validate full profile payload (used by /profile and PUT /api/v1/profile). */
export function validateProfileFields(fields: {
	dateOfBirth: string;
	highestDegree: string;
	degreeTitle: string;
	degreeSpecialization: string;
	gender: string;
	whatsappNumber: string;
	religion: string;
	hasDisability: boolean;
	domicileRegion?: string | null;
	yearsOfExperience?: string | number | null;
	additionalDegrees?: string[];
	certificationsLicenses?: string[];
	isExServiceman?: boolean;
	isGovtServant?: boolean;
	preferredEmploymentType?: string | null;
	consent: boolean;
	allowedEducationLevels: string[];
}):
	| {
			ok: true;
			data: {
				dateOfBirth: Date;
				highestDegree: string;
				degreeTitle: string;
				degreeSpecialization: string | null;
				gender: ProfileGender;
				whatsappNumber: string;
				religion: ProfileReligion;
				hasDisability: boolean;
				domicileRegion: ProfileDomicileKey | null;
				yearsOfExperience: number;
				additionalDegrees: string[];
				certificationsLicenses: string[];
				isExServiceman: boolean;
				isGovtServant: boolean;
				preferredEmploymentType: PreferredEmploymentType;
			};
	  }
	| { ok: false; error: string } {
	const stage1 = validateStage1Fields({
		dateOfBirth: fields.dateOfBirth,
		gender: fields.gender,
		whatsappNumber: fields.whatsappNumber,
		religion: fields.religion,
		hasDisability: fields.hasDisability,
		domicileRegion: fields.domicileRegion,
		isExServiceman: fields.isExServiceman,
		isGovtServant: fields.isGovtServant
	});
	if (!stage1.ok) return stage1;

	const stage2 = validateStage2Fields({
		highestDegree: fields.highestDegree,
		degreeTitle: fields.degreeTitle,
		degreeSpecialization: fields.degreeSpecialization,
		allowedEducationLevels: fields.allowedEducationLevels,
		yearsOfExperience: fields.yearsOfExperience,
		additionalDegrees: fields.additionalDegrees,
		certificationsLicenses: fields.certificationsLicenses,
		preferredEmploymentType: fields.preferredEmploymentType
	});
	if (!stage2.ok) return stage2;

	if (!fields.consent) {
		return {
			ok: false,
			error: 'Please consent to storing your profile and receiving job-match emails.'
		};
	}

	return {
		ok: true,
		data: {
			dateOfBirth: stage1.data.dateOfBirth,
			highestDegree: stage2.data.highestDegree,
			degreeTitle: stage2.data.degreeTitle,
			degreeSpecialization: stage2.data.degreeSpecialization,
			gender: stage1.data.gender,
			whatsappNumber: stage1.data.whatsappNumber,
			religion: stage1.data.religion,
			hasDisability: stage1.data.hasDisability,
			domicileRegion: stage1.data.domicileRegion,
			yearsOfExperience: stage2.data.yearsOfExperience,
			additionalDegrees: stage2.data.additionalDegrees,
			certificationsLicenses: stage2.data.certificationsLicenses,
			isExServiceman: stage1.data.isExServiceman,
			isGovtServant: stage1.data.isGovtServant,
			preferredEmploymentType: stage2.data.preferredEmploymentType
		}
	};
}

export async function replaceJobInterestKeywords(userId: string, keywords: string[]): Promise<void> {
	await transaction(async () => {
		await execute(`DELETE FROM user_job_interests WHERE user_id = $1`, [userId]);
		for (const keyword of keywords) {
			await execute(
				`INSERT INTO user_job_interests (id, user_id, keyword, created_at)
				 VALUES ($1, $2, $3, NOW())
				 ON CONFLICT (user_id, keyword) DO NOTHING`,
				[crypto.randomUUID(), userId, keyword]
			);
		}
	});
}

type UpdateProfileInput = Partial<{
	date_of_birth: Date | null;
	highest_degree: string | null;
	degree_title: string | null;
	degree_specialization: string | null;
	graduation_date: Date | null;
	gender: string | null;
	whatsapp_number: string | null;
	religion: string;
	has_disability: boolean;
	domicile_region: string | null;
	years_of_experience: number;
	additional_degrees: string[];
	certifications_licenses: string[];
	is_ex_serviceman: boolean;
	is_govt_servant: boolean;
	preferred_employment_type: string | null;
	consent_given_at: Date | null;
}>;

const UPDATABLE_COLUMNS: (keyof UpdateProfileInput)[] = [
	'date_of_birth',
	'highest_degree',
	'degree_title',
	'degree_specialization',
	'graduation_date',
	'gender',
	'whatsapp_number',
	'religion',
	'has_disability',
	'domicile_region',
	'years_of_experience',
	'additional_degrees',
	'certifications_licenses',
	'is_ex_serviceman',
	'is_govt_servant',
	'preferred_employment_type',
	'consent_given_at'
];

async function runProfileUpdate(
	userId: string,
	data: UpdateProfileInput,
	includeExtended: boolean
): Promise<void> {
	const sets: string[] = [];
	const params: unknown[] = [];

	for (const column of UPDATABLE_COLUMNS) {
		if (!(column in data)) continue;
		if (!includeExtended && EXTENDED_COLUMN_NAMES.has(column)) continue;
		params.push(data[column]);
		sets.push(`"${column}" = $${params.length}`);
	}

	if (!sets.length) return;

	sets.push('updated_at = NOW()');
	params.push(userId);
	await execute(
		`UPDATE user_profiles SET ${sets.join(', ')} WHERE id = $${params.length}`,
		params
	);
}

export async function updateUserProfile(userId: string, data: UpdateProfileInput): Promise<void> {
	try {
		await runProfileUpdate(userId, data, true);
	} catch (err) {
		if (!isUndefinedColumnError(err)) throw err;
		console.warn(
			'user_profiles extended columns missing; apply prisma/user-profiles-personalization-migration.sql. Falling back to legacy columns.'
		);
		await runProfileUpdate(userId, data, false);
	}
}

export async function deleteUserAccount(userId: string): Promise<void> {
	await transaction(async () => {
		await execute(`DELETE FROM saved_searches WHERE user_id = $1`, [userId]);
		await execute(`UPDATE search_logs SET user_id = NULL WHERE user_id = $1`, [userId]);
		await execute(`UPDATE visitors SET user_id = NULL WHERE user_id = $1`, [userId]);
		await execute(`DELETE FROM user_profiles WHERE id = $1`, [userId]);
	});
}
