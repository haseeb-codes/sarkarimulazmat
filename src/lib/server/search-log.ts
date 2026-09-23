import { deferDb } from '$lib/server/db';
import { insertSearchLog } from '$lib/server/analytics-raw';
import { jobFiltersSnapshot } from '$lib/server/filters-snapshot';
import type { JobFilters } from '$lib/server/jobs';
import { isLikelyBot, type JobQueryTracking } from '$lib/server/request-context';

function filtersToLogPayload(filters: JobFilters) {
	const snapshot = jobFiltersSnapshot(filters);

	return {
		...snapshot,
		keyword: snapshot.keyword ? String(snapshot.keyword).slice(0, 80) : null,
		q: snapshot.q ? String(snapshot.q).slice(0, 80) : null
	};
}

/** Fire-and-forget search log — never throws to the caller. */
export function logSearch(
	filters: JobFilters,
	resultCount: number,
	tracking: JobQueryTracking
): void {
	if (isLikelyBot(tracking.userAgent)) return;

	deferDb(() =>
		insertSearchLog({
			visitorId: tracking.visitorId ?? null,
			userId: tracking.userId ?? null,
			ipAddress: tracking.ipAddress ?? null,
			path: tracking.path,
			userAgent: tracking.userAgent ?? null,
			browser: tracking.browser ?? null,
			browserVersion: tracking.browserVersion ?? null,
			os: tracking.os ?? null,
			deviceType: tracking.deviceType ?? null,
			filters: filtersToLogPayload(filters),
			resultCount
		})
	);
}
