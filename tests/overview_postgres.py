"""验证协会概览跨表统计和旧库缺项的响应语义。"""

import os
from urllib.parse import urlencode

from fastapi import FastAPI
from postgres_fixture import run_isolated
from shared_course_create import request
from sqlalchemy import create_engine, text

from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.core.config import Settings
from app.overview.repository import summarize
from app.overview.router import router


def scenario(owner):
    """验证学校和期次限定同一人群，重复获证与任期只计一人。

    Args:
        owner: 临时库的建表和种子数据连接。
    """
    owner.execute("""
        CREATE SCHEMA zg;
        CREATE TYPE zg.personal AS (training_status text, school text);
        CREATE TABLE zg.account(account_id text PRIMARY KEY, personal zg.personal);
        CREATE TABLE zg.member_identity(account_id text, school text);
        CREATE TABLE zg.account_term(account_id text, kind text, ended_at timestamptz);
        CREATE TABLE zg.account_certifications(account_id text, level text, granted boolean);
        INSERT INTO zg.account VALUES ('a', ROW('训练中','甲校')), ('b', ROW('训练中','乙校')), ('c', ROW('退出训练','甲校'));
        INSERT INTO zg.member_identity VALUES ('a','甲校'), ('b','乙校'), ('c','甲校');
        INSERT INTO zg.account_term VALUES ('a','student',NULL), ('b','student',NULL),
            ('a','ta',NULL), ('a','ta',NULL), ('c','student',NULL);
        INSERT INTO zg.account_certifications VALUES ('a','初阶',true), ('a','初阶',true), ('c','初阶',false);
    """)
    engine = create_engine(os.environ["DATABASE_URL"].replace("postgresql://", "postgresql+psycopg://", 1))
    try:
        with engine.begin() as connection:
            connection.execute(text("SET TRANSACTION READ ONLY"))
            result = summarize(connection, "甲校", None)
            assert result["members"] == 2 and result["schools"] == 1
            assert result["grade_students"] == [{"grade": "未填写年级", "students": 1}]
            assert result["active_students"] == result["active_assistants"] == 1
            assert result["active_association_assistants"] is None and result["active_camp_assistants"] is None
            assert result["certifications"]["初阶"] == 1
            assert result["camp_participants"] is None and result["courses"] is None
            assert summarize(connection, None, 2026) == {"unavailable": ["camp_periods"]}
        owner.execute("""
            ALTER TYPE zg.personal ADD ATTRIBUTE grade text;
            UPDATE zg.account SET personal.grade = '2025级' WHERE account_id IN ('a','c');
            UPDATE zg.account SET personal.grade = '2026级' WHERE account_id = 'b';
            ALTER TABLE zg.account ADD COLUMN camp_periods integer[] NOT NULL DEFAULT '{}';
            UPDATE zg.account SET camp_periods='{2026}' WHERE account_id IN ('a','b','c');
            ALTER TABLE zg.account_term ADD COLUMN term_id text;
            UPDATE zg.account_term SET term_id = CASE WHEN ctid = (SELECT min(ctid) FROM zg.account_term WHERE kind='ta')
                THEN 'ta-course' ELSE 'ta-camp' END WHERE kind='ta';
            CREATE TABLE zg.teaching_assignment(term_id text, course_id text, ended_at timestamptz);
            INSERT INTO zg.teaching_assignment VALUES ('ta-course','course',NULL);
            CREATE TABLE zg.admin_assistant_scope_revision(term_id text, revision bigint, classroom_ids text[]);
            INSERT INTO zg.admin_assistant_scope_revision VALUES ('ta-camp',1,'{room}');
            CREATE TABLE zg.certification(certification_id text, student_id text, status text, submitted_at bigint);
            INSERT INTO zg.certification VALUES ('x','a','minister_approved',1), ('y','a','processing',1),
                ('z','b','minister_approved',1), ('w','c','minister_approved',NULL);
            CREATE TABLE zg.course(course_id text, name text);
            CREATE TABLE zg.admin_course_version(course_id text);
            CREATE TABLE zg.enrollment_data(account_id text, course_id text);
            CREATE TABLE zg.task(course_id text, chapter_id text, task_id text, counts_toward_progress boolean);
            CREATE TABLE zg.task_progress(account_id text, course_id text, chapter_id text, task_id text, done boolean);
            INSERT INTO zg.course VALUES ('course','课程'), ('draft','草稿');
            INSERT INTO zg.admin_course_version VALUES ('course'), ('course');
            INSERT INTO zg.enrollment_data VALUES ('a','course'), ('b','course');
            INSERT INTO zg.task VALUES ('course','chapter','one',true), ('course','chapter','two',true),
                ('course','chapter','ignored',false);
            INSERT INTO zg.task_progress VALUES ('a','course','chapter','one',true),
                ('b','course','chapter','one',true), ('b','course','chapter','two',true);
        """)
        with engine.begin() as connection:
            connection.execute(text("SET TRANSACTION READ ONLY"))
            result = summarize(connection, None, 2026)
            assert result["members"] == result["camp_participants"] == 3
            assert result["camp_active_students"] == result["active_students"] == 2
            assert result["grade_students"] == [
                {"grade": "2025级", "students": 1}, {"grade": "2026级", "students": 1},
            ]
            assert result["certification_pending"] == 2
            assert {row["school"]: row["students"] for row in result["school_students"]} == {"甲校": 1, "乙校": 1}
            assert result["courses"] == [{"course_id": "course", "name": "课程", "learners": 1}]
            assert result["unavailable"] == []
            assert summarize(connection, "乙校", 2026)["courses"][0]["learners"] == 0
        app = FastAPI()
        app.state.settings = Settings(_env_file=None, learning_database_url=os.environ["DATABASE_URL"])
        app.include_router(router)
        endpoint = "/api/auth/overview"
        query = urlencode({"school": "甲校", "camp_year": 2026}).encode()
        request(app, "GET", endpoint, 401, query_string=query)
        app.dependency_overrides[current_admin] = lambda: Identity(id="admin", name="管理员", role="admin")
        result, _ = request(app, "GET", endpoint, 200, query_string=query)
        assert (result["school"], result["camp_year"]) == ("甲校", 2026)
        matching_accounts = owner.execute("""
            SELECT a.account_id FROM zg.account a JOIN zg.member_identity m USING (account_id)
            WHERE m.school = %s AND %s = ANY(a.camp_periods) ORDER BY a.account_id
        """, ("甲校", 2026)).fetchall()
        assert matching_accounts == [("a",), ("c",)]
        assert result["camp_active_students"] == result["certification_pending"] == 1
        assert result["school_students"] == [{"school": "甲校", "students": 1}]
        assert result["grade_students"] == [{"grade": "2025级", "students": 1}]
        assert result["members"] == result["camp_participants"] == len(matching_accounts)
        assert result["active_students"] == result["active_assistants"] == 1
        assert result["active_association_assistants"] == result["active_camp_assistants"] == 1
        assert result["certifications"]["初阶"] == 1
        assert result["courses"] == [{"course_id": "course", "name": "课程", "learners": 1}]
        empty_query = urlencode({"school": "甲校", "camp_year": 2027}).encode()
        empty, _ = request(app, "GET", endpoint, 200, query_string=empty_query)
        assert empty["members"] == empty["camp_participants"] == empty["courses"][0]["learners"] == 0
        assert empty["active_association_assistants"] == empty["active_camp_assistants"] == 0
        assert empty["certifications"] == {level: 0 for level in ("初阶", "中阶", "高阶", "卓越")}

        owner.execute("""
            CREATE ROLE course_writer LOGIN;
            GRANT USAGE ON SCHEMA zg TO course_writer;
            GRANT SELECT ON zg.account, zg.member_identity, zg.account_term, zg.course,
                zg.admin_course_version, zg.enrollment_data, zg.task, zg.task_progress TO course_writer;
        """)
        app.state.settings = Settings(_env_file=None, learning_database_url=os.environ["LEARNING_DATABASE_URL"])
        partial, _ = request(app, "GET", endpoint, 200, query_string=query)
        assert partial == {**result, "certifications": None, "certification_pending": None,
                           "active_association_assistants": None, "active_camp_assistants": None,
                           "unavailable": ["certifications", "certification_pending"]}

        owner.execute("""GRANT SELECT ON zg.account_certifications, zg.certification, zg.teaching_assignment,
                         zg.admin_assistant_scope_revision TO course_writer""")
        restored, _ = request(app, "GET", endpoint, 200, query_string=query)
        assert restored == result

        owner.execute("REVOKE SELECT ON zg.member_identity FROM course_writer")
        request(app, "GET", endpoint, 503, query_string=query)
    finally:
        engine.dispose()


if __name__ == "__main__":
    run_isolated(scenario)
    print("协会概览隔离 PostgreSQL 回归通过")
