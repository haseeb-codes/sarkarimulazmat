import { error } from '@sveltejs/kit';
import {
	getJobCategoryPage,
	getJobCategoryTagLabel,
	SITE_HREF,
	type JobCategoryPageDef
} from '$lib/job-category-pages';
import { loadJobCategoryJobs } from '$lib/server/job-category-jobs';
import type { ListJob } from '$lib/server/job-list-dto';
import {
	parseSocialImageFormat,
	parseSocialImagePage,
	SOCIAL_IMAGE_FORMATS,
	type SocialImageFormat
} from '$lib/social-job-images';

export type SocialJobImageData = {
	category: JobCategoryPageDef;
	label: string;
	jobs: ListJob[];
	totalJobs: number;
	format: SocialImageFormat;
	page: number;
	totalPages: number;
	updatedAt: string;
	listUrl: string;
	width: number;
	height: number;
};

export async function loadSocialJobImageData(
	slug: string,
	formatParam: string | null | undefined,
	pageParam: string | null | undefined
): Promise<SocialJobImageData> {
	const category = getJobCategoryPage(slug);
	if (!category) {
		error(404, 'Specialization not found');
	}

	const format = parseSocialImageFormat(formatParam);
	const requestedPage = parseSocialImagePage(pageParam);
	const config = SOCIAL_IMAGE_FORMATS[format];

	const result = await loadJobCategoryJobs(category, {
		page: requestedPage,
		pageSize: config.jobsPerPage
	});

	return {
		category,
		label: getJobCategoryTagLabel(slug),
		jobs: result.jobs,
		totalJobs: result.total,
		format,
		page: result.page,
		totalPages: result.totalPages,
		updatedAt: result.updatedAt,
		listUrl: `${SITE_HREF}/${category.slug}`,
		width: config.width,
		height: config.height
	};
}
