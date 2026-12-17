import { getJobCategoryTagsForJob, type JobCategoryTagRef } from '$lib/job-category-pages';
import {
	getJobAdKind,
	getJobAdThumbUrl,
	getJobAdUrl,
	getJobApplyLink,
	toDateKey,
	type JobApplyLink
} from '$lib/jobs-utils';
import type { JobPostingRow } from '$lib/server/jobs';
import type { UserProfileRecord } from '$lib/server/user-profile';

export type DetailJobDto = {
	row_id: number | null;
	slug: string;
	active: boolean | null;
	title: string | null;
	department: string | null;
	collar: string | null;
	qualification_level: number | null;
	degrees: string | null;
	degree_area: string | null;
	education_level: string | null;
	education_years: number | null;
	certifications: string | null;
	license_required: string | null;
	place_of_posting: string | null;
	domicile: string | null;
	experience: number | null;
	gender: string | null;
	is_quota_basis: boolean | null;
	disability_quota: boolean | null;
	minority_quota: boolean | null;
	salary: number | null;
	salary_estimated: number | null;
	last_date_to_apply: string | null;
	application_postal_address: string | null;
	file_creation_date: string | null;
	province: string | null;
	employment_type: string | null;
	application_online_address: string | null;
	ad_code: string | null;
	url: string | null;
	posted_by: string | null;
	vacancies: number | null;
	application_fee: string | null;
	challan_fee_amount: number | null;
	max_age: number | null;
	notes: string | null;
	project_program_name: string | null;
	email: string | null;
	grade: string | null;
	grade_derived: string | null;
	age_relaxation: string | null;
	min_age: number | null;
	apply_within_days: number | null;
	female_headcount: number | null;
	news_source: string | null;
	donor_name: string | null;
	male_headcount: number | null;
	disparity_quota: boolean | null;
	license_root: boolean | null;
	cloudflare_file_path: string | null;
	ad_date: string | null;
	url_web_title: string | null;
	is_active: number | null;
	ad_slug: string | null;
	is_women_only_job: number | null;
	is_transgender_only_job: number | null;
	tags: JobCategoryTagRef[];
	ad_url: string | null;
	ad_thumb_url: string | null;
	ad_kind: 'image' | 'pdf' | 'other' | null;
	apply_link: JobApplyLink | null;
};

export function toDetailJobDto(row: JobPostingRow): DetailJobDto {
	return {
		row_id: row.row_id,
		slug: row.slug,
		active: row.active,
		title: row.title,
		department: row.department,
		collar: row.collar,
		qualification_level: row.qualification_level,
		degrees: row.degrees,
		degree_area: row.degree_area,
		education_level: row.education_level,
		education_years: row.education_years,
		certifications: row.certifications,
		license_required: row.license_required,
		place_of_posting: row.place_of_posting,
		domicile: row.domicile,
		experience: row.experience,
		gender: row.gender,
		is_quota_basis: row.is_quota_basis,
		disability_quota: row.disability_quota,
		minority_quota: row.minority_quota,
		salary: row.salary,
		salary_estimated: row.salary_estimated,
		last_date_to_apply: toDateKey(row.last_date_to_apply),
		application_postal_address: row.application_postal_address,
		file_creation_date: toDateKey(row.file_creation_date),
		province: row.province,
		employment_type: row.employment_type,
		application_online_address: row.application_online_address,
		ad_code: row.ad_code,
		url: row.url,
		posted_by: row.posted_by,
		vacancies: row.vacancies,
		application_fee: row.application_fee,
		challan_fee_amount: row.challan_fee_amount,
		max_age: row.max_age,
		notes: row.notes,
		project_program_name: row.project_program_name,
		email: row.email,
		grade: row.grade,
		grade_derived: row.grade_derived,
		age_relaxation: row.age_relaxation,
		min_age: row.min_age,
		apply_within_days: row.apply_within_days,
		female_headcount: row.female_headcount,
		news_source: row.news_source,
		donor_name: row.donor_name,
		male_headcount: row.male_headcount,
		disparity_quota: row.disparity_quota,
		license_root: row.license_root,
		cloudflare_file_path: row.cloudflare_file_path,
		ad_date: toDateKey(row.ad_date),
		url_web_title: row.url_web_title,
		is_active: row.is_active,
		ad_slug: row.ad_slug,
		is_women_only_job: row.is_women_only_job,
		is_transgender_only_job: row.is_transgender_only_job,
		tags: getJobCategoryTagsForJob(row as unknown as Parameters<typeof getJobCategoryTagsForJob>[0]),
		ad_url: getJobAdUrl(row.cloudflare_file_path),
		ad_thumb_url: getJobAdThumbUrl(row.cloudflare_file_path),
		ad_kind: getJobAdKind(row.cloudflare_file_path),
		apply_link: getJobApplyLink(row.application_online_address, row.email)
	};
}

export function toMobileProfileDto(profile: UserProfileRecord) {
	return {
		id: profile.id,
		email: profile.email,
		name: profile.name,
		image: profile.image,
		date_of_birth: toDateKey(profile.date_of_birth),
		highest_degree: profile.highest_degree,
		degree_title: profile.degree_title,
		degree_specialization: profile.degree_specialization,
		gender: profile.gender,
		whatsapp_number: profile.whatsapp_number,
		religion: profile.religion,
		has_disability: profile.has_disability,
		domicile_region: profile.domicile_region,
		years_of_experience: profile.years_of_experience,
		additional_degrees: profile.additional_degrees,
		certifications_licenses: profile.certifications_licenses,
		is_ex_serviceman: profile.is_ex_serviceman,
		is_govt_servant: profile.is_govt_servant,
		preferred_employment_type: profile.preferred_employment_type,
		email_subscribed: profile.email_subscribed,
		consent_given_at: profile.consent_given_at ? profile.consent_given_at.toISOString() : null
	};
}
