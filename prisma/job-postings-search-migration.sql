-- PostgreSQL search, trigram, precomputed age relaxation, and partial eligibility indexes
-- for fast, high-relevance Personalized Jobs on "JobPostings".
--
-- Safe to run multiple times (idempotent). Works on both Supabase and Neon.
-- Apply manually against Postgres when deploying; the web app auto-detects these
-- columns/extensions and gracefully falls back until this migration is applied.

-- 1. Enable trigram extension (accelerates ILIKE, ~* regex, and <% typo-tolerant matching)
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 2. Precomputed numeric age relaxation (eliminates per-row regex parsing at query time).
--    0  = no age relaxation allowed / unspecified
--    1..15 = explicit relaxation years extracted from text (defaults to 5 when text says e.g. "As per Govt rules")
ALTER TABLE "JobPostings"
    ADD COLUMN IF NOT EXISTS age_relaxation_years SMALLINT GENERATED ALWAYS AS (
        (
            CASE
                WHEN age_relaxation IS NULL
                    OR btrim(age_relaxation) = ''
                    OR lower(btrim(age_relaxation)) IN ('no', 'none', 'na', 'n/a', 'nil', '0', '-')
                    OR age_relaxation ~* '\mno\s+(age\s+)?relaxation\M'
                THEN 0
                ELSE LEAST(
                    COALESCE(
                        ((regexp_match(age_relaxation, '(\d{1,2})\s*(?:\+|year|yr)', 'i'))[1])::int,
                        5
                    ),
                    15
                )
            END
        )::smallint
    ) STORED;

-- 3. Weighted full-text search vector (built-in Postgres FTS with English stemming).
--    Weight A: title, degree_area, degrees (strongest background signal)
--    Weight B: department, project_program_name, certifications, license_required, grade_derived, grade
--    Weight C: education_level, domicile, place_of_posting, posted_by, donor_name, url_web_title
ALTER TABLE "JobPostings"
    ADD COLUMN IF NOT EXISTS search_tsv tsvector GENERATED ALWAYS AS (
        setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
        setweight(to_tsvector('english', coalesce(degree_area, '') || ' ' || coalesce(degrees, '')), 'A') ||
        setweight(
            to_tsvector(
                'english',
                coalesce(department, '') || ' ' ||
                coalesce(project_program_name, '') || ' ' ||
                coalesce(certifications, '') || ' ' ||
                coalesce(license_required, '') || ' ' ||
                coalesce(grade_derived, '') || ' ' ||
                coalesce(grade, '')
            ),
            'B'
        ) ||
        setweight(
            to_tsvector(
                'english',
                coalesce(education_level, '') || ' ' ||
                coalesce(domicile, '') || ' ' ||
                coalesce(place_of_posting, '') || ' ' ||
                coalesce(posted_by, '') || ' ' ||
                coalesce(donor_name, '') || ' ' ||
                coalesce(url_web_title, '')
            ),
            'C'
        )
    ) STORED;

-- 4. Partial GIN full-text index (active postings only — stays tiny and hot in memory)
CREATE INDEX IF NOT EXISTS job_postings_active_search_tsv_gin
    ON "JobPostings" USING gin (search_tsv)
    WHERE is_active = 1;

-- 5. Partial GIN trigram indexes (active postings only — accelerates ~*, ILIKE, and <%)
CREATE INDEX IF NOT EXISTS job_postings_active_title_trgm
    ON "JobPostings" USING gin (title gin_trgm_ops)
    WHERE is_active = 1;

CREATE INDEX IF NOT EXISTS job_postings_active_degree_area_trgm
    ON "JobPostings" USING gin (degree_area gin_trgm_ops)
    WHERE is_active = 1;

CREATE INDEX IF NOT EXISTS job_postings_active_degrees_trgm
    ON "JobPostings" USING gin (degrees gin_trgm_ops)
    WHERE is_active = 1;

CREATE INDEX IF NOT EXISTS job_postings_active_department_trgm
    ON "JobPostings" USING gin (department gin_trgm_ops)
    WHERE is_active = 1;

CREATE INDEX IF NOT EXISTS job_postings_active_certifications_trgm
    ON "JobPostings" USING gin (certifications gin_trgm_ops)
    WHERE is_active = 1;

CREATE INDEX IF NOT EXISTS job_postings_active_license_trgm
    ON "JobPostings" USING gin (license_required gin_trgm_ops)
    WHERE is_active = 1;

-- 6. Partial B-tree indexes for Personalized Jobs eligibility gates & default ordering
CREATE INDEX IF NOT EXISTS job_postings_active_qual_exp_idx
    ON "JobPostings" (qualification_level, experience)
    WHERE is_active = 1;

CREATE INDEX IF NOT EXISTS job_postings_active_age_relax_idx
    ON "JobPostings" (min_age, max_age, age_relaxation_years)
    WHERE is_active = 1;

CREATE INDEX IF NOT EXISTS job_postings_active_deadline_idx
    ON "JobPostings" (last_date_to_apply)
    WHERE is_active = 1;

CREATE INDEX IF NOT EXISTS job_postings_active_default_sort_idx
    ON "JobPostings" (ad_date DESC NULLS LAST, file_creation_date DESC NULLS LAST, row_id DESC)
    WHERE is_active = 1;

-- Refresh planner statistics after adding generated columns and indexes
ANALYZE "JobPostings";
