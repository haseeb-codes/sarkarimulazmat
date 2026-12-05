import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { resolveAuthenticatedUserId } from '$lib/server/mobile-auth';
import { deleteSavedSearchForUser } from '$lib/server/saved-searches';

export const DELETE: RequestHandler = async ({ params, request, locals }) => {
	const userId = await resolveAuthenticatedUserId(request, locals);
	if (!userId) {
		return json({ error: 'Authentication required.' }, { status: 401 });
	}

	const id = params.id?.trim();
	if (!id) {
		return json({ error: 'Invalid saved search ID.' }, { status: 400 });
	}

	try {
		const deleted = await deleteSavedSearchForUser(userId, id);
		if (!deleted) {
			return json({ error: 'Saved search not found.' }, { status: 404 });
		}
		return json({ ok: true });
	} catch (err) {
		console.error('DELETE /api/v1/saved-searches/[id] failed', err);
		return json({ error: 'Could not delete saved search.' }, { status: 500 });
	}
};
