const isDev = process.env.NODE_ENV !== 'production';
let undiciPromise: Promise<typeof import('undici')> | undefined;
let insecureAgent: import('undici').Agent | undefined;

/**
 * Auth.js fetch wrapper. In local dev, some Windows setups fail TLS verification
 * (`UNABLE_TO_VERIFY_LEAF_SIGNATURE`) when calling Google OAuth endpoints.
 * Undici is loaded only in development; production uses the platform fetch.
 */
export async function authFetch(
	input: Parameters<typeof fetch>[0],
	init?: RequestInit
): Promise<Response> {
	if (!isDev) {
		return fetch(input, init);
	}

	const { Agent, fetch: undiciFetch } = await (undiciPromise ??= import('undici'));
	insecureAgent ??= new Agent({ connect: { rejectUnauthorized: false } });

	return undiciFetch(input as string, {
		...(init as object),
		dispatcher: insecureAgent
	} as Parameters<typeof undiciFetch>[1]) as unknown as Promise<Response>;
}
