import db, { databaseConnectionSource } from '$lib/server/db';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ platform }) => {
	const started = Date.now();
	const via = databaseConnectionSource(platform?.env);
	try {
		await db.$queryRaw`SELECT 1`;
		return Response.json(
			{ ok: true, db: true, via, ms: Date.now() - started },
			{ status: 200 }
		);
	} catch (error) {
		console.error('Database health check failed', error);
		return Response.json(
			{ ok: false, db: false, via, ms: Date.now() - started },
			{ status: 503 }
		);
	}
};
