/**
 * Auth.js fetch wrapper. In local Windows dev, some setups fail TLS verification
 * (`UNABLE_TO_VERIFY_LEAF_SIGNATURE`) when calling Google OAuth endpoints.
 * Undici is only loaded in Vite's DEV builds; production uses platform fetch.
 */
export async function authFetch(
	input: Parameters<typeof fetch>[0],
	init?: RequestInit
): Promise<Response> {
	if (!import.meta.env.DEV) {
		return fetch(input, init);
	}

	const { Agent, fetch: undiciFetch } = await import('undici');
	const insecureAgent = new Agent({ connect: { rejectUnauthorized: false } });

	return undiciFetch(input as string, {
		...(init as object),
		dispatcher: insecureAgent
	} as Parameters<typeof undiciFetch>[1]) as unknown as Promise<Response>;
}
