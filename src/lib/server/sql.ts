/**
 * Lightweight parameterized SQL fragment builder for hot-path `pg` queries.
 * Never interpolate untrusted strings into SQL — only use `param()` / allowlisted idents.
 */

export class SqlBuilder {
	readonly params: unknown[] = [];
	private readonly clauses: string[] = [];

	/** Bind a value and return `$n` placeholder. */
	param(value: unknown): string {
		this.params.push(value);
		return `$${this.params.length}`;
	}

	and(clause: string): this {
		if (clause.trim()) this.clauses.push(`(${clause})`);
		return this;
	}

	or(parts: string[]): string {
		const filtered = parts.filter((p) => p.trim());
		if (!filtered.length) return 'FALSE';
		if (filtered.length === 1) return filtered[0]!;
		return `(${filtered.join(' OR ')})`;
	}

	andGroup(parts: string[]): string {
		const filtered = parts.filter((p) => p.trim());
		if (!filtered.length) return 'TRUE';
		if (filtered.length === 1) return filtered[0]!;
		return `(${filtered.join(' AND ')})`;
	}

	get whereSql(): string {
		if (!this.clauses.length) return '';
		return `WHERE ${this.clauses.join(' AND ')}`;
	}
}

/** Escape `%`, `_`, `\` for use inside ILIKE patterns (ESCAPE '\'). */
export function escapeLike(value: string): string {
	return value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

export function ilikeContains(column: string, value: string, b: SqlBuilder): string {
	return `${column} ILIKE ${b.param(`%${escapeLike(value)}%`)} ESCAPE '\\'`;
}

export function ilikeEquals(column: string, value: string, b: SqlBuilder): string {
	return `${column} ILIKE ${b.param(escapeLike(value))} ESCAPE '\\'`;
}

export function ilikeStartsWith(column: string, value: string, b: SqlBuilder): string {
	return `${column} ILIKE ${b.param(`${escapeLike(value)}%`)} ESCAPE '\\'`;
}

export function ilikeEndsWith(column: string, value: string, b: SqlBuilder): string {
	return `${column} ILIKE ${b.param(`%${escapeLike(value)}`)} ESCAPE '\\'`;
}

/** Escape regex metacharacters for PostgreSQL POSIX regex (`~*`). */
export function escapeRegex(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Case-insensitive whole-word / phrase match using Postgres `\m...\M` word boundaries.
 * Falls back to `ilikeContains` when the term starts/ends with punctuation (e.g. `C++`, `.NET`).
 */
export function regexWordMatch(column: string, term: string, b: SqlBuilder): string {
	const cleaned = term.trim();
	if (!cleaned) return 'FALSE';
	if (/^[A-Za-z0-9]/.test(cleaned) && /[A-Za-z0-9]$/.test(cleaned)) {
		const pattern = `\\m${escapeRegex(cleaned)}\\M`;
		return `${column} ~* ${b.param(pattern)}`;
	}
	return ilikeContains(column, cleaned, b);
}

/**
 * GIN-indexable `pg_trgm` word-similarity predicate (`term <% column`).
 * Uses PostgreSQL's `pg_trgm.word_similarity_threshold` (default 0.6).
 */
export function trgmWordSimilar(column: string, term: string, b: SqlBuilder): string {
	const cleaned = term.trim();
	if (!cleaned) return 'FALSE';
	return `${b.param(cleaned)} <% ${column}`;
}

const TSQUERY_STOP_WORDS = new Set([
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
	'hons',
	'honours',
	'honors',
	'degree',
	'degrees',
	'pass'
]);

/**
 * Build a syntax-safe PostgreSQL `to_tsquery('english', ...)` string from user phrases.
 * Tokens within a phrase are AND-ed (`&`); distinct phrases are OR-ed (`|`).
 * Returns `null` when no valid alphanumeric tokens remain.
 */
export function buildSafeOrTsQuery(phrases: string[], maxPhrases = 24): string | null {
	const seen = new Set<string>();
	const groups: string[] = [];

	for (const raw of phrases) {
		if (groups.length >= maxPhrases) break;
		const tokens = raw
			.toLowerCase()
			.replace(/[^a-z0-9\s]+/g, ' ')
			.split(/\s+/)
			.filter((tok) => tok.length >= 2 && !TSQUERY_STOP_WORDS.has(tok));
		if (!tokens.length) continue;

		const expr = tokens.length === 1 ? tokens[0]! : `(${tokens.join(' & ')})`;
		if (seen.has(expr)) continue;
		seen.add(expr);
		groups.push(expr);
	}

	return groups.length ? groups.join(' | ') : null;
}

/** Quote an allowlisted SQL identifier (column / table). */
export function ident(name: string): string {
	if (!/^[a-z_][a-z0-9_]*$/i.test(name)) {
		throw new Error(`Invalid SQL identifier: ${name}`);
	}
	return `"${name}"`;
}
