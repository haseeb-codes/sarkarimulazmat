import {
	getJobCategoryTagsForJob,
	JOB_CATEGORY_COLUMNS,
	type JobCategoryColumn,
	type JobCategoryTagRef
} from '$lib/job-category-pages';
import type { Prisma } from '$lib/server/generated/prisma/client';

/**
 * Narrow select for list cards / API / infinite scroll.
 * Avoid selecting the full wide `JobPostings` row (notes, flags, etc.).
 */
export const LIST_JOB_SELECT = {
	row_id: true,
	slug: true,
	title: true,
	department: true,
	education_level: true,
	project_program_name: true,
	degree_area: true,
	degrees: true,
	grade: true,
	place_of_posting: true,
	domicile: true,
	gender: true,
	disability_quota: true,
	collar: true,
	donor_name: true,
	salary: true,
	min_age: true,
	max_age: true,
	ad_date: true,
	last_date_to_apply: true,
	cloudflare_file_path: true,
	application_online_address: true,
	email: true,
	url_web_title: true,
	file_creation_date: true,
	salary_estimated: true,
	...Object.fromEntries(JOB_CATEGORY_COLUMNS.map((column) => [column, true]))
} as const satisfies Prisma.JobPostingsSelect;

/** Public job shape for browse lists, API, and SvelteKit hydration — no internal DB fields. */
export type ListJob = {
	row_id: number;
	slug: string;
	title: string | null;
	department: string | null;
	education_level: string | null;
	project_program_name: string | null;
	degree_area: string | null;
	degrees: string | null;
	grade: string | null;
	place_of_posting: string | null;
	domicile: string | null;
	gender: string | null;
	disability_quota: boolean | null;
	collar: string | null;
	donor_name: string | null;
	salary: number | null;
	min_age: number | null;
	max_age: number | null;
	ad_date: string | null;
	last_date_to_apply: string | null;
	cloudflare_file_path: string | null;
	application_online_address: string | null;
	email: string | null;
	url_web_title: string | null;
	/** Curated category tags shown on the job card (allowlisted). */
	tags: JobCategoryTagRef[];
};

type ListJobSource = {
	row_id: number;
	slug: string;
	title: string | null;
	department: string | null;
	education_level: string | null;
	project_program_name: string | null;
	degree_area: string | null;
	degrees: string | null;
	grade: string | null;
	place_of_posting: string | null;
	domicile: string | null;
	gender: string | null;
	disability_quota: boolean | null;
	collar: string | null;
	donor_name: string | null;
	salary: number | null;
	min_age: number | null;
	max_age: number | null;
	ad_date: string | Date | null;
	last_date_to_apply: string | Date | null;
	cloudflare_file_path: string | null;
	application_online_address: string | null;
	email: string | null;
	url_web_title: string | null;
} & Partial<Record<JobCategoryColumn, number | null>>;

function toDateOnly(value: string | Date | null | undefined): string | null {
	if (value == null) return null;
	if (value instanceof Date) {
		return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
	}
	const s = String(value);
	return s.length >= 10 ? s.slice(0, 10) : s || null;
}

export function toListJob(job: ListJobSource): ListJob {
	return {
		row_id: job.row_id,
		slug: job.slug,
		title: job.title,
		department: job.department,
		education_level: job.education_level,
		project_program_name: job.project_program_name,
		degree_area: job.degree_area,
		degrees: job.degrees,
		grade: job.grade,
		place_of_posting: job.place_of_posting,
		domicile: job.domicile,
		gender: job.gender,
		disability_quota: job.disability_quota,
		collar: job.collar,
		donor_name: job.donor_name,
		salary: job.salary,
		min_age: job.min_age,
		max_age: job.max_age,
		ad_date: toDateOnly(job.ad_date),
		last_date_to_apply: toDateOnly(job.last_date_to_apply),
		cloudflare_file_path: job.cloudflare_file_path,
		application_online_address: job.application_online_address,
		email: job.email,
		url_web_title: job.url_web_title,
		tags: getJobCategoryTagsForJob(job)
	};
}

export function toListJobs(jobs: ListJobSource[]): ListJob[] {
	return jobs.map(toListJob);
}
