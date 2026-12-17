-- Upgrade JobPostings.search_tsv to also index grade, grade_derived, donor_name,
-- and url_web_title so cross-field queries like "bps 17 lahore", "world bank economist",
-- and "ppsc computer" hit the partial GIN index directly.
--
-- Safe to run multiple times (idempotent). Works on both Supabase and Neon.

DROP INDEX IF EXISTS job_postings_active_search_tsv_gin;

ALTER TABLE "JobPostings"
    DROP COLUMN IF EXISTS search_tsv;

ALTER TABLE "JobPostings"
    ADD COLUMN search_tsv tsvector GENERATED ALWAYS AS (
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

CREATE INDEX IF NOT EXISTS job_postings_active_search_tsv_gin
    ON "JobPostings" USING gin (search_tsv)
    WHERE is_active = 1;

-- Also add partial trigram index on place_of_posting for fast city autocomplete & matching
CREATE INDEX IF NOT EXISTS job_postings_active_place_trgm
    ON "JobPostings" USING gin (place_of_posting gin_trgm_ops)
    WHERE is_active = 1;

ANALYZE "JobPostings";
