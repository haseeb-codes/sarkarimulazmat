-- Add government-sector personalization fields to user_profiles.
-- Safe to run multiple times (idempotent) and non-blocking on Postgres 11+.
-- Apply manually against Postgres (Supabase / Neon) when deploying.

ALTER TABLE user_profiles
    ADD COLUMN IF NOT EXISTS domicile_region TEXT,
    ADD COLUMN IF NOT EXISTS years_of_experience SMALLINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS additional_degrees TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS certifications_licenses TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS is_ex_serviceman BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS is_govt_servant BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS preferred_employment_type TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'user_profiles_years_of_experience_check'
    ) THEN
        ALTER TABLE user_profiles
            ADD CONSTRAINT user_profiles_years_of_experience_check
            CHECK (years_of_experience >= 0 AND years_of_experience <= 50);
    END IF;
END
$$;
