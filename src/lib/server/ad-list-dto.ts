/** Public ad shape for browse lists and SvelteKit hydration. */
export type ListAd = {
	ad_slug: string;
	ad_code: string | null;
	ad_headline: string | null;
	vacancies: number | null;
	posted_by: string | null;
	last_date_to_apply: string | null;
	file_creation_date: string | null;
	cloudflare_file_path: string | null;
};

/** Ad detail page — includes scan URL and summary fields. */
export type AdDetail = ListAd & {
	ad_content: string | null;
	ad_full_text_summary: string | null;
};

type ListAdSource = {
	ad_slug: string;
	ad_code: string | null;
	ad_headline: string | null;
	vacancies: number | null;
	posted_by: string | null;
	last_date_to_apply: Date | string | null;
	file_creation_date: Date | string | null;
	cloudflare_file_path: string | null;
};

type AdDetailSource = ListAdSource & {
	ad_content: string | null;
	ad_full_text_summary: string | null;
};

function toDateKey(value: Date | string | null | undefined): string | null {
	if (value == null) return null;
	if (value instanceof Date) {
		return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
	}
	const s = String(value);
	return s.length >= 10 ? s.slice(0, 10) : s || null;
}

export function toListAd(ad: ListAdSource): ListAd {
	return {
		ad_slug: ad.ad_slug,
		ad_code: ad.ad_code,
		ad_headline: ad.ad_headline,
		vacancies: ad.vacancies,
		posted_by: ad.posted_by,
		last_date_to_apply: toDateKey(ad.last_date_to_apply),
		file_creation_date: toDateKey(ad.file_creation_date),
		cloudflare_file_path: ad.cloudflare_file_path
	};
}

export function toListAds(ads: ListAdSource[]): ListAd[] {
	return ads.map(toListAd);
}

export function toAdDetail(ad: AdDetailSource): AdDetail {
	return {
		...toListAd(ad),
		ad_content: ad.ad_content,
		ad_full_text_summary: ad.ad_full_text_summary
	};
}
