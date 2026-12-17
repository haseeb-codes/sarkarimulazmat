/**
 * XSS-safe text highlighting for search queries (returns plain segments — never raw HTML).
 */
import { expandSearchQuery } from '$lib/search-query';

export type TextSegment = {
	text: string;
	match: boolean;
};

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Split `text` into matched / unmatched segments for the active search query `q`.
 * Highlights exact query tokens and expanded acronyms/synonyms (e.g. "LDC" -> "Lower Division Clerk").
 */
export function highlightTextSegments(
	text: string | null | undefined,
	query: string | null | undefined
): TextSegment[] {
	if (!text) return [];
	const q = query?.trim();
	if (!q || q.length < 2) return [{ text, match: false }];

	const expanded = expandSearchQuery(q);
	const terms = new Set<string>();
	for (const group of expanded.tokenGroups) {
		for (const term of group) {
			const clean = term.trim();
			if (clean.length >= 2) terms.add(clean);
		}
	}
	if (!terms.size) return [{ text, match: false }];

	// Match longer phrases first so "Lower Division Clerk" highlights cleanly as one span.
	const sorted = [...terms].sort((a, b) => b.length - a.length).slice(0, 16);
	const pattern = sorted
		.map((term) => {
			const escaped = escapeRegExp(term);
			return term.length <= 2 ? `\\b${escaped}\\b` : escaped;
		})
		.join('|');

	let regex: RegExp;
	try {
		regex = new RegExp(`(${pattern})`, 'gi');
	} catch {
		return [{ text, match: false }];
	}

	const parts = text.split(regex);
	if (parts.length <= 1) return [{ text, match: false }];

	const segments: TextSegment[] = [];
	for (let i = 0; i < parts.length; i++) {
		const chunk = parts[i];
		if (!chunk) continue;
		// Capturing group splits place matches at odd indices.
		segments.push({ text: chunk, match: i % 2 === 1 });
	}
	return segments;
}
