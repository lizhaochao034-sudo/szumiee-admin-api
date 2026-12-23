-- Refuse rollback once actor records or admin-created courses exist.
BEGIN;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM zg.course WHERE created_by_admin_actor_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM zg.admin_actor)
       OR EXISTS (SELECT 1 FROM zg.course WHERE created_by IS NULL) THEN
        RAISE EXCEPTION 'course admin actor migration contains data and cannot be rolled back safely';
    END IF;
END;
$$;

ALTER TABLE zg.course
    DROP CONSTRAINT IF EXISTS course_created_by_admin_actor_fkey,
    DROP COLUMN IF EXISTS created_by_admin_actor_id;

DROP INDEX IF EXISTS zg.course_created_by_admin_actor_idx;

ALTER TABLE zg.course
    ALTER COLUMN created_by SET NOT NULL;

DROP TABLE zg.admin_actor;

COMMIT;
