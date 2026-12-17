-- Optional performance indexes for JobPostings filter/sort paths.
-- Run manually against Postgres when ready (requires appropriate privileges).
-- Eligibility / sort columns
CREATE INDEX IF NOT EXISTS job_postings_is_active_idx ON "JobPostings" (is_active);
CREATE INDEX IF NOT EXISTS job_postings_active_ad_date_idx ON "JobPostings" (is_active, ad_date);
CREATE INDEX IF NOT EXISTS job_postings_active_last_date_idx ON "JobPostings" (is_active, last_date_to_apply);
CREATE INDEX IF NOT EXISTS job_postings_ad_date_idx ON "JobPostings" (ad_date DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS job_postings_last_date_idx ON "JobPostings" (last_date_to_apply ASC NULLS LAST);
CREATE INDEX IF NOT EXISTS job_postings_grade_idx ON "JobPostings" (grade);
CREATE INDEX IF NOT EXISTS job_postings_education_level_idx ON "JobPostings" (education_level);
CREATE INDEX IF NOT EXISTS job_postings_min_age_idx ON "JobPostings" (min_age);
CREATE INDEX IF NOT EXISTS job_postings_max_age_idx ON "JobPostings" (max_age);

-- Trigram, full-text search (search_tsv), precomputed age_relaxation_years,
-- and partial active-job indexes now live in:
--   prisma/job-postings-search-migration.sql
-- Apply that file for Personalized Jobs and search performance.
