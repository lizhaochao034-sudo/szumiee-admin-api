"""补齐临时验收库中的学习路线、成员档案与部门名单。"""

from postgres_fixture import ROOT


ROUTE_SCHEMA = """
    ALTER TABLE zg.route ADD COLUMN period text NOT NULL DEFAULT '2026-2027',
        ADD COLUMN description text, ADD COLUMN level text NOT NULL DEFAULT '初阶',
        ADD COLUMN status text NOT NULL DEFAULT 'draft', ADD COLUMN created_by text REFERENCES zg.account,
        ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(), ADD UNIQUE (route_id, period);
    ALTER TABLE zg.learning_route_release ADD COLUMN published_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN published_updated_at timestamptz NOT NULL DEFAULT now(),
        ADD FOREIGN KEY (route_id) REFERENCES zg.route;
    ALTER TABLE zg.account ADD FOREIGN KEY (route_id) REFERENCES zg.route;
    ALTER TABLE zg.course ADD COLUMN description text, ADD COLUMN level text NOT NULL DEFAULT '初阶',
        ADD COLUMN status text NOT NULL DEFAULT 'active', ADD COLUMN created_by text REFERENCES zg.account,
        ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
        ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
    CREATE TABLE zg.course_cohort (
        course_id text REFERENCES zg.course, cohort_id text, pos integer NOT NULL,
        PRIMARY KEY (course_id, cohort_id)
    );
    ALTER TABLE zg.chapter ADD COLUMN no text NOT NULL DEFAULT '1';
    ALTER TABLE zg.task ADD COLUMN no text NOT NULL DEFAULT '1', ADD COLUMN description text,
        ADD COLUMN estimated_minutes integer NOT NULL DEFAULT 30;
    UPDATE zg.chapter SET no = pos::text;
    UPDATE zg.task SET no = pos::text;
    CREATE TABLE zg.course_material (course_id text REFERENCES zg.course, pos integer, name text, oss_key text, url text);

    DELETE FROM zg.route_course;
    DELETE FROM zg.route_stage;
    ALTER TABLE zg.route_stage ADD PRIMARY KEY (route_id, period, stage_id),
        ADD UNIQUE (route_id, period, level), ADD FOREIGN KEY (route_id, period) REFERENCES zg.route (route_id, period);
    ALTER TABLE zg.route_course ADD PRIMARY KEY (route_id, pos),
        ADD UNIQUE (route_id, period, stage_id, stage_pos) DEFERRABLE,
        ADD FOREIGN KEY (route_id, period, stage_id) REFERENCES zg.route_stage (route_id, period, stage_id),
        ADD FOREIGN KEY (course_id, period) REFERENCES zg.course_cohort (course_id, cohort_id);
"""

PEOPLE_SCHEMA = """
    ALTER TYPE zg.personal ADD ATTRIBUTE major text;
    ALTER TYPE zg.personal ADD ATTRIBUTE student_number text;
    ALTER TABLE zg.account_term ADD COLUMN started_at timestamptz DEFAULT now(),
        ADD COLUMN legacy_start_unknown boolean DEFAULT false;
    ALTER TABLE zg.account DROP COLUMN name;
    ALTER TABLE zg.account ADD COLUMN name text GENERATED ALWAYS AS (COALESCE((personal).name, username)) STORED;
    CREATE TYPE zg.acct_duty_kind AS ENUM ('student', 'ta', 'department_head', 'department_officer');

    UPDATE zg.account SET personal.major = '电子信息工程', personal.student_number = 'DEMO-2026-' || account_id
        WHERE account_id IN ('a', 'b', 'c', 'd', 'e', 'f');
    ALTER TABLE zg.member_identity RENAME TO sample_member_identity;
    CREATE VIEW zg.member_identity AS
        SELECT a.account_id, (a.personal).school AS school,
            COALESCE(s.engineer_level, (a.personal).engineer_level) AS engineer_level,
            (a."职务").department AS department
        FROM zg.account a LEFT JOIN zg.sample_member_identity s USING (account_id);
"""

ROUTE_ROWS = """
    UPDATE zg.route SET description = '2026–2027 学年培养路线', created_by = 'a';
    UPDATE zg.route SET name = '卓工协会学习路线 · 基础班' WHERE route_id = 'b';
    INSERT INTO zg.route (route_id, name, description, period, status, created_by)
        VALUES ('history-2025', '2025 学年学习路线', '上一学年的培养路线', '2025-2026', 'archived', 'a');
    UPDATE zg.course SET level = '中阶' WHERE course_id = 'qt';
    UPDATE zg.course SET status = 'draft' WHERE course_id = 'b';
    INSERT INTO zg.course_cohort (course_id, cohort_id, pos)
        SELECT course_id, '2026-2027', 1 FROM zg.course;
    INSERT INTO zg.route_stage VALUES
        ('a', '2026-2027', 'a-intro', '初阶'), ('a', '2026-2027', 'a-mid', '中阶'),
        ('b', '2026-2027', 'b-intro', '初阶');
    INSERT INTO zg.route_course (route_id, period, stage_id, course_id, stage_pos, pos, course_version_id)
        SELECT entries.route_id, '2026-2027', entries.stage_id, entries.course_id, entries.stage_pos,
            entries.pos, v.version_id
        FROM (VALUES ('a', 'a-intro', 'a', 1, 1), ('a', 'a-intro', 'board', 2, 2),
                ('a', 'a-intro', 'mcu', 3, 3), ('a', 'a-intro', 'stm', 4, 4),
                ('a', 'a-intro', 'stm-study', 5, 5), ('a', 'a-mid', 'qt', 1, 6),
                ('b', 'b-intro', 'a', 1, 1)) AS entries(route_id, stage_id, course_id, stage_pos, pos)
        JOIN zg.admin_course_version v ON v.course_id = entries.course_id AND v.version_number = 1;
    UPDATE zg.learning_route_release rel SET snapshot = rel.snapshot || jsonb_build_object(
        'name', r.name, 'description', r.description), published_updated_at = r.updated_at
        FROM zg.route r WHERE rel.route_id = r.route_id;
    INSERT INTO zg.learning_student_identity (service_account_id, student_id)
        SELECT gen_random_uuid(), account_id FROM zg.account WHERE account_id IN ('a', 'b', 'c', 'd');
"""

CAMP_ROWS = """
    INSERT INTO zg.admin_camp_group (camp_year, group_id, name) VALUES
        (2026, '00000000-0000-4000-8000-000000002601', '第一组'),
        (2026, '00000000-0000-4000-8000-000000002602', '第二组');
    INSERT INTO zg.admin_camp_group_member (camp_year, group_id, account_id) VALUES
        (2026, '00000000-0000-4000-8000-000000002601', 'a'),
        (2026, '00000000-0000-4000-8000-000000002601', 'b'),
        (2026, '00000000-0000-4000-8000-000000002602', 'c'),
        (2026, '00000000-0000-4000-8000-000000002602', 'd'),
        (2026, '00000000-0000-4000-8000-000000002602', 'f');
    UPDATE zg.admin_camp_group SET leader_account_id = 'a' WHERE name = '第一组';
"""


def seedPeople(db):
    """在 seedLearning 和 seedOverview 之后补齐三页共用的隔离库表与样例。"""
    db.execute(ROUTE_SCHEMA)
    db.execute(PEOPLE_SCHEMA)
    for migration in (
        'route_distribution.sql', 'admin_route_course_version.sql', 'admin_route_workflow.sql', 'admin_camp_groups.sql',
    ):
        db.execute((ROOT / 'migrations/shared' / migration).read_text(encoding='utf-8'))
    db.execute(ROUTE_ROWS)
    db.execute(CAMP_ROWS)
