import { DOMICILE_REGIONS, getDomicileRegion, type DomicileRegionKey } from '$lib/domicile-regions';

const STORAGE_KEY = 'user-domicile-region';

/** Explicit skip — prompt was answered with “don’t filter by domicile”. */
export const USER_DOMICILE_NONE = 'none' as const;

export type StoredUserDomicile = DomicileRegionKey | typeof USER_DOMICILE_NONE;

/** Region options offered in the first-visit domicile prompt (excludes “Any”, Sindh Urban/Rural). */
const PROMPT_EXCLUDED = new Set(['any', 'sindh_urban', 'sindh_rural']);

/** Friendlier display names used only in the domicile prompt. */
const PROMPT_LABELS: Partial<Record<DomicileRegionKey, string>> = {
	ict: 'Islamabad',
	ajk: 'Azad Kashmir',
	gb: 'Gilgit-Baltistan'
};

export const DOMICILE_PROMPT_REGIONS = DOMICILE_REGIONS.filter(
	(
		region
	): region is Exclude<
		(typeof DOMICILE_REGIONS)[number],
		{ key: 'any' | 'sindh_urban' | 'sindh_rural' }
	> => !PROMPT_EXCLUDED.has(region.key)
).map((region) => ({
	key: region.key,
	label: PROMPT_LABELS[region.key] ?? region.label
}));

function isStoredUserDomicile(value: string): value is StoredUserDomicile {
	if (value === USER_DOMICILE_NONE) return true;
	const region = getDomicileRegion(value);
	return Boolean(region && region.key !== 'any');
}

/** `null` means the user has never answered the domicile prompt. */
export function getUserDomicile(): StoredUserDomicile | null {
	if (typeof localStorage === 'undefined') return null;
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		if (stored == null || stored === '') return null;
		if (isStoredUserDomicile(stored)) return stored;
	} catch {
		/* ignore */
	}
	return null;
}

export function setUserDomicile(value: StoredUserDomicile): void {
	try {
		localStorage.setItem(STORAGE_KEY, value);
	} catch {
		/* ignore */
	}
}

/** Remove the saved domicile preference (e.g. when the user clears the filter). */
export function clearUserDomicile(): void {
	try {
		localStorage.removeItem(STORAGE_KEY);
	} catch {
		/* ignore */
	}
}

export function domicilePromptRegions() {
	return DOMICILE_PROMPT_REGIONS;
}
