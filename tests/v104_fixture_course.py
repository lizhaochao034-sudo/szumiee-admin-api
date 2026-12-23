"""只读导出真实 C 语言内容，并用该内容覆盖隔离验收课程。"""

from datetime import datetime
import json
import os
from pathlib import Path
import runpy
from stat import S_IMODE
from tempfile import mkdtemp

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from sqlalchemy.engine import make_url

from postgres_fixture import OWNER, ROOT
from app.learning.course.drafts import draft_detail
from app.learning.course.schemas import CourseDetail

SHARED_HELPER = Path('/tmp/v104-shared-readonly-8072.py')
SAMPLE_COURSE_ID = 'a'
SHARED_QUERIES = {
    'chapters': '''SELECT chapter_id, pos, name, no FROM zg.chapter
                   WHERE course_id = %s ORDER BY pos, chapter_id''',
    'tasks': '''SELECT task_id, chapter_id, pos, name, no, description, estimated_minutes,
                       counts_toward_progress, requirement FROM zg.task
                WHERE course_id = %s ORDER BY chapter_id, pos, task_id''',
    'materials': '''SELECT pos, name, oss_key, url FROM zg.course_material
                    WHERE course_id = %s ORDER BY pos''',
    'assignments': '''SELECT assignment_id, name, description, pdf_original_name, pdf_oss_key,
                             ppt_required, repository_required, video_required, student_pdf_required, status,
                             created_at::text AS created_at, steps FROM zg.assignment
                      WHERE course_id = %s ORDER BY created_at, assignment_id''',
    'files': '''SELECT f.file_id::text AS file_id, f.assignment_id, f.kind, f.original_name,
                       encode(f.payload, 'hex') AS payload_hex, f.created_at::text AS created_at
                FROM zg.assignment_file f JOIN zg.assignment a USING (assignment_id)
                WHERE a.course_id = %s ORDER BY f.created_at, f.file_id''',
}
ASSIGNMENT_SCHEMA = '''
    CREATE TABLE zg.assignment (
        assignment_id text PRIMARY KEY, course_id text NOT NULL REFERENCES zg.course,
        name text NOT NULL, description text, pdf_original_name text NOT NULL, pdf_oss_key text NOT NULL,
        ppt_required boolean NOT NULL, repository_required boolean NOT NULL, video_required boolean NOT NULL,
        student_pdf_required boolean, status text NOT NULL, created_by text NOT NULL REFERENCES zg.account,
        created_at timestamptz NOT NULL, steps text[] NOT NULL CHECK (cardinality(steps) = 4)
    );
'''


def exportRealCourse() -> Path:
    """通过现有只读入口导出课程正文与大作业，将快照放入权限 0700 的临时目录。"""
    url = make_url(runpy.run_path(str(SHARED_HELPER))['get_shared_url']())
    with psycopg.connect(
        host=url.host, port=url.port, dbname=url.database, user=url.username,
        password=url.password, row_factory=dict_row, **url.query,
    ) as shared:
        shared.execute('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
        identity = shared.execute('''
            SELECT current_database() AS db, current_setting('transaction_read_only') AS read_only
        ''').fetchone()
        if identity != {'db': 'zhuogong_dev', 'read_only': 'on'}:
            raise RuntimeError('共享课程读取只能在 zhuogong_dev 只读事务进行')
        rows = shared.execute('''
            SELECT course_id, name, description, level, status, updated_at::text AS updated_at
            FROM zg.course WHERE name = %s
        ''', ('C 语言',)).fetchall()
        if len(rows) != 1:
            raise RuntimeError('共享库必须恰有一门名为 C 语言的课程')
        course = rows[0]
        payload = {'schema': 1, 'course': course}
        # 显式列清单不包含人员、进度、提交或资料提取码。
        for key, statement in SHARED_QUERIES.items():
            payload[key] = shared.execute(statement, (course['course_id'],)).fetchall()

    directory = Path(mkdtemp(prefix='v104-real-course-', dir='/tmp'))
    path = directory / 'course.json'
    with os.fdopen(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'w', encoding='utf-8') as stream:
        json.dump(payload, stream, ensure_ascii=False)
    return path


def _loadSnapshot(path: Path) -> dict:
    path = Path(path)
    if path.is_symlink() or path.parent.is_symlink() or path.parent.resolve().parent != Path('/tmp'):
        raise ValueError('真实课程快照须位于 /tmp 下的私有目录')
    if (not path.is_file() or S_IMODE(path.stat().st_mode) != 0o600
            or S_IMODE(path.parent.stat().st_mode) != 0o700
            or path.stat().st_uid != os.getuid() or path.parent.stat().st_uid != os.getuid()):
        raise ValueError('课程快照与目录须属于当前用户，权限为 0600 与 0700')
    payload = json.loads(path.read_text(encoding='utf-8'))
    if (payload['schema'] != 1 or payload['course']['name'] != 'C 语言'
            or not all(payload[key] for key in ('chapters', 'tasks', 'assignments'))):
        raise ValueError('快照缺少 C 语言课程正文或大作业')
    return payload


def _replaceContent(db, payload: dict) -> None:
    db.execute('''
        UPDATE zg.course SET name = %(name)s, description = %(description)s, level = %(level)s,
            status = %(status)s, updated_at = %(updated_at)s WHERE course_id = 'a';
    ''', payload['course'])
    db.execute('''
        DELETE FROM zg.task_progress WHERE course_id = 'a';
        DELETE FROM zg.chapter_access WHERE course_id = 'a';
        DELETE FROM zg.task WHERE course_id = 'a';
        DELETE FROM zg.chapter WHERE course_id = 'a';
        DELETE FROM zg.course_material WHERE course_id = 'a';
    ''')
    with db.cursor() as cursor:
        cursor.executemany('''
            INSERT INTO zg.chapter (course_id, chapter_id, pos, name, no)
            VALUES ('a', %(chapter_id)s, %(pos)s, %(name)s, %(no)s)
        ''', payload['chapters'])
        cursor.executemany('''
            INSERT INTO zg.task (course_id, chapter_id, task_id, pos, name, no, description,
                                 estimated_minutes, counts_toward_progress, requirement)
            VALUES ('a', %(chapter_id)s, %(task_id)s, %(pos)s, %(name)s, %(no)s, %(description)s,
                    %(estimated_minutes)s, %(counts_toward_progress)s, %(requirement)s)
        ''', payload['tasks'])
        cursor.executemany('''
            INSERT INTO zg.course_material (course_id, pos, name, oss_key, url)
            VALUES ('a', %(pos)s, %(name)s, %(oss_key)s, %(url)s)
        ''', payload['materials'])


def _seedAssignments(db, payload: dict) -> None:
    db.execute(ASSIGNMENT_SCHEMA)
    migration = (ROOT / 'migrations/shared/assignment_files.sql').read_text(encoding='utf-8')
    # 使用调用方事务，附件迁移自带的事务边界只用于共享库独立执行。
    db.execute(migration.split('BEGIN;', 1)[1].rsplit('COMMIT;', 1)[0])
    with db.cursor() as cursor:
        cursor.executemany('''
            INSERT INTO zg.assignment (course_id, created_by, assignment_id, name, description,
                pdf_original_name, pdf_oss_key, ppt_required, repository_required, video_required,
                student_pdf_required, status, created_at, steps)
            VALUES ('a', 'a', %(assignment_id)s, %(name)s, %(description)s,
                %(pdf_original_name)s, %(pdf_oss_key)s, %(ppt_required)s, %(repository_required)s,
                %(video_required)s, %(student_pdf_required)s, %(status)s, %(created_at)s, %(steps)s)
        ''', payload['assignments'])
        cursor.executemany('''
            INSERT INTO zg.assignment_file (file_id, assignment_id, kind, original_name, payload, created_at)
            VALUES (%(file_id)s, %(assignment_id)s, %(kind)s, %(original_name)s,
                    decode(%(payload_hex)s, 'hex'), %(created_at)s)
        ''', payload['files'])
    db.execute('GRANT SELECT ON zg.assignment, zg.assignment_file TO progress_reader')


def _updateVersion(db, payload: dict) -> None:
    periods = db.execute('''
        SELECT cohort_id FROM zg.course_cohort WHERE course_id = 'a' ORDER BY pos, cohort_id
    ''').fetchall()
    tasksByChapter = {chapter['chapter_id']: [] for chapter in payload['chapters']}
    with db.cursor(row_factory=dict_row) as cursor:
        tasks = cursor.execute('''
            SELECT chapter_id, task_id, name, no, description, estimated_minutes, counts_toward_progress,
                   requirement, xmin::text AS revision FROM zg.task WHERE course_id = 'a' ORDER BY pos, task_id
        ''')
        for task in tasks:
            tasksByChapter[task['chapter_id']].append(task)
    course = CourseDetail.model_validate({
        **payload['course'], 'course_id': SAMPLE_COURSE_ID,
        'updated_at': datetime.fromisoformat(payload['course']['updated_at']),
        'chapter_count': len(payload['chapters']), 'periods': [row[0] for row in periods],
        'chapters': [dict(chapter, tasks=tasksByChapter[chapter['chapter_id']]) for chapter in payload['chapters']],
        'materials': payload['materials'],
    })
    draft = draft_detail(course)
    # 仅在隔离建库事务中补齐初始版本，提交前恢复保护，保留所有既有版本引用。
    db.execute('ALTER TABLE zg.admin_course_version DISABLE TRIGGER admin_course_version_immutable')
    updated = db.execute('''
        UPDATE zg.admin_course_version SET name = %s, draft_revision = %s, snapshot = %s
        WHERE course_id = 'a' AND version_number = 1
    ''', (course.name, draft.draft_revision, Jsonb(draft.model_dump(mode='json', exclude={'draft_revision'}))))
    db.execute('ALTER TABLE zg.admin_course_version ENABLE TRIGGER admin_course_version_immutable')
    if updated.rowcount != 1:
        raise RuntimeError('课程版本夹具尚未初始化')


def _remapProgress(db, payload: dict, partialAt: datetime) -> None:
    db.execute('''
        INSERT INTO zg.task_progress (account_id, course_id, chapter_id, task_id, done, updated_at)
        SELECT e.account_id, t.course_id, t.chapter_id, t.task_id, true, COALESCE(e.finished_at, now())
        FROM zg.enrollment_data e JOIN zg.task t USING (course_id)
        WHERE e.course_id = 'a' AND e.completed AND t.counts_toward_progress;
    ''')
    orderedTasks = sorted(payload['tasks'], key=lambda task: (task['pos'], task['task_id']))
    partial = []
    # 各完成一半的必修与选修，维持统计及进行中样例所展示的 50% 进度。
    for kinds in ({'required', None}, {'optional'}):
        group = [task for task in orderedTasks if task['counts_toward_progress'] and task['requirement'] in kinds]
        partial.extend(group[:len(group) // 2])
    with db.cursor() as cursor:
        cursor.executemany('''
            INSERT INTO zg.task_progress (account_id, course_id, chapter_id, task_id, done, updated_at)
            VALUES ('a', 'a', %(chapter_id)s, %(task_id)s, true, %(updated_at)s)
        ''', [dict(task, updated_at=partialAt) for task in partial])
        accessible = {task['chapter_id'] for task in partial}
        cursor.executemany('''
            INSERT INTO zg.chapter_access (account_id, course_id, chapter_id, accessible)
            VALUES ('a', 'a', %s, %s)
        ''', [(chapter['chapter_id'], chapter['chapter_id'] in accessible) for chapter in payload['chapters']])


def seedRealCourse(db, snapshotPath: Path) -> None:
    """在隔离验收库覆盖课程 a，保留课程版本 ID、路线关联及演示学员的统计状态。"""
    info = db.info
    socket = Path(info.host).resolve()
    if (info.dbname != 'postgres' or info.user != OWNER
            or socket.parent != Path('/tmp') or not socket.name.startswith('zg-regression-')):
        raise RuntimeError('只能向 run_isolated 创建的临时 PostgreSQL 集群导入课程')
    payload = _loadSnapshot(snapshotPath)
    with db.transaction():
        partialAt, = db.execute('''
            SELECT COALESCE(max(updated_at), now()) FROM zg.task_progress WHERE course_id = 'a' AND account_id = 'a'
        ''').fetchone()
        _replaceContent(db, payload)
        _seedAssignments(db, payload)
        _updateVersion(db, payload)
        _remapProgress(db, payload, partialAt)


if __name__ == '__main__':
    print(exportRealCourse())
