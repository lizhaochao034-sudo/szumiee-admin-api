-- A24–A27 独立课程版本。按部署角色单独授权 SELECT（读端）和 SELECT/INSERT（发布端）。
BEGIN;

CREATE TABLE IF NOT EXISTS zg.admin_course_version (
    course_id text NOT NULL REFERENCES zg.course (course_id),
    version_id uuid PRIMARY KEY,
    version_number bigint NOT NULL CHECK (version_number > 0),
    draft_revision text NOT NULL CHECK (draft_revision ~ '^[0-9a-f]{64}$'),
    name text NOT NULL,
    status text NOT NULL DEFAULT 'published' CHECK (status = 'published'),
    snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
    release_notes text,
    published_by text NOT NULL,
    published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (course_id, version_number),
    UNIQUE (course_id, draft_revision)
);

CREATE OR REPLACE FUNCTION zg.reject_admin_course_version_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'published course versions are immutable' USING ERRCODE = '55000';
END;
$$;

DROP TRIGGER IF EXISTS admin_course_version_immutable ON zg.admin_course_version;
CREATE TRIGGER admin_course_version_immutable
    BEFORE UPDATE OR DELETE OR TRUNCATE ON zg.admin_course_version
    FOR EACH STATEMENT EXECUTE FUNCTION zg.reject_admin_course_version_mutation();

COMMIT;
