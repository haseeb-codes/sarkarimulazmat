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

/** Quote an allowlisted SQL identifier (column / table). */
export function ident(name: string): string {
	if (!/^[a-z_][a-z0-9_]*$/i.test(name)) {
		throw new Error(`Invalid SQL identifier: ${name}`);
	}
	return `"${name}"`;
}
