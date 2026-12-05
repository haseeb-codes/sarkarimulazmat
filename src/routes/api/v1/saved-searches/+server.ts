import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { parseJobFilters } from '$lib/server/jobs';
import { resolveAuthenticatedUserId } from '$lib/server/mobile-auth';
import {
	createSavedSearchForUser,
	listSavedSearchesForUser
} from '$lib/server/saved-searches';

export const GET: RequestHandler = async ({ request, locals }) => {
	const userId = await resolveAuthenticatedUserId(request, locals);
	if (!userId) {
		return json({ error: 'Authentication required.' }, { status: 401 });
	}

	try {
		const items = await listSavedSearchesForUser(userId);
		return json({ savedSearches: items });
	} catch (err) {
		console.error('GET /api/v1/saved-searches failed', err);
		return json({ error: 'Could not load saved searches.' }, { status: 500 });
	}
};

export const POST: RequestHandler = async ({ request, locals, url }) => {
	const userId = await resolveAuthenticatedUserId(request, locals);
	if (!userId) {
		return json({ error: 'Authentication required.' }, { status: 401 });
	}

	let body: { query?: unknown; label?: unknown };
	try {
		body = (await request.json()) as { query?: unknown; label?: unknown };
	} catch {
		return json({ error: 'Invalid JSON request body.' }, { status: 400 });
	}

	const rawQuery = typeof body.query === 'string' ? body.query.trim() : '';
	const label = typeof body.label === 'string' ? body.label.trim() : undefined;
	const filterUrl = new URL(url.origin);
	if (rawQuery) {
		filterUrl.search = rawQuery.startsWith('?') ? rawQuery : `?${rawQuery}`;
	}

	try {
		const filters = parseJobFilters(filterUrl);
		const result = await createSavedSearchForUser(userId, filters, label);
		if (!result.ok) {
			const status = result.reason === 'limit' ? 400 : 409;
			const error =
				result.reason === 'limit'
					? 'You can save up to 10 searches.'
					: 'This search is already saved.';
			return json({ error, reason: result.reason }, { status });
		}

		return json({ savedSearch: result.item }, { status: 201 });
	} catch (err) {
		console.error('POST /api/v1/saved-searches failed', err);
		return json({ error: 'Could not save search.' }, { status: 500 });
	}
};
