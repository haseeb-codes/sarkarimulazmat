import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	getDomicileFlagCounts,
	getDonorNameCounts,
	getEducationLevelCounts,
	getGradeDerivedCounts,
	getJobsExpiringByDate,
	getJobsPostedLast7Days
} from '$lib/server/trends';
import type { TrendPoint } from '$lib/trends-types';

function emptyOnError(label: string, promise: Promise<TrendPoint[]>): Promise<TrendPoint[]> {
	return promise.catch((err) => {
		console.error(`Failed to load trends (${label}):`, err);
		return [] as TrendPoint[];
	});
}

export const GET: RequestHandler = async () => {
	try {
		const [
			jobsPostedLast7Days,
			jobsExpiringByDate,
			gradeDerived,
			educationLevels,
			donors,
			domicileFlags
		] = await Promise.all([
			emptyOnError('jobsPostedLast7Days', getJobsPostedLast7Days()),
			emptyOnError('jobsExpiringByDate', getJobsExpiringByDate()),
			emptyOnError('gradeDerived', getGradeDerivedCounts()),
			emptyOnError('educationLevels', getEducationLevelCounts()),
			emptyOnError('donors', getDonorNameCounts()),
			emptyOnError('domicileFlags', getDomicileFlagCounts())
		]);

		return json({
			jobsPostedLast7Days,
			jobsExpiringByDate,
			gradeDerived,
			educationLevels,
			donors,
			domicileFlags
		});
	} catch (err) {
		console.error('GET /api/v1/trends failed', err);
		return json({ error: 'Could not load job market trends' }, { status: 500 });
	}
};
