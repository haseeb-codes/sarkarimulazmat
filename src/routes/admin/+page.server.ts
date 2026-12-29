import { redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { clearAdminSessionCookie } from '$lib/server/admin-auth';
import {
	getAdminOverview,
	getDegreeCounts,
	getGenderCounts,
	getNewUsersLast30Days,
	getRecentEmails,
	getReligionCounts,
	getTopJobInterestKeywords
} from '$lib/server/admin-stats';
import type { TrendPoint } from '$lib/trends-types';
import type { AdminEmailRow, AdminOverview } from '$lib/admin-types';

function emptyPointsOnError(label: string, promise: Promise<TrendPoint[]>): Promise<TrendPoint[]> {
	return promise.catch((err) => {
		console.error(`Failed to load admin chart: ${label}`, err);
		return [] as TrendPoint[];
	});
}

function emptyOverviewOnError(promise: Promise<AdminOverview>): Promise<AdminOverview> {
	return promise.catch((err) => {
		console.error('Failed to load admin overview', err);
		return {
			users: 0,
			emails: 0,
			jobInterests: 0,
			categoryPages: 0,
			ads: 0,
			emailSubscribedUsers: 0
		};
	});
}

function emptyEmailsOnError(promise: Promise<AdminEmailRow[]>): Promise<AdminEmailRow[]> {
	return promise.catch((err) => {
		console.error('Failed to load admin emails', err);
		return [] as AdminEmailRow[];
	});
}

export const load: PageServerLoad = () => {
	return {
		overview: emptyOverviewOnError(getAdminOverview()),
		newUsersLast30Days: emptyPointsOnError('newUsersLast30Days', getNewUsersLast30Days()),
		genders: emptyPointsOnError('genders', getGenderCounts()),
		degrees: emptyPointsOnError('degrees', getDegreeCounts()),
		religions: emptyPointsOnError('religions', getReligionCounts()),
		jobInterestKeywords: emptyPointsOnError(
			'jobInterestKeywords',
			getTopJobInterestKeywords()
		),
		recentEmails: emptyEmailsOnError(getRecentEmails())
	};
};

export const actions: Actions = {
	logout: async ({ cookies }) => {
		clearAdminSessionCookie(cookies);
		redirect(303, '/admin/login');
	}
};
