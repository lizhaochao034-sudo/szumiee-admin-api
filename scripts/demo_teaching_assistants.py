"""仅供隔离验收启动器挂载的助教工作流。"""

from contextlib import closing, contextmanager
from pathlib import Path
import sqlite3
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.auth.dependencies import Admin, check_origin


ID = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
COURSES = {'c': 'C 语言', 'stm32': 'STM32 学习'}
ROOMS = {2026: {'a': 'A 教室', 'b': 'B 教室'}, 2027: {'a': 'A 教室'}}
GRADES = ('2025级', '2026级', '2027级')
MEMBERS = (
    ('m1', '张明远', '202600101', '组织部', '深圳大学', '2026级', 2026),
    ('m2', '李思涵', '202600102', '宣传部', '深圳大学', '2026级', 2026),
    ('m3', '陈子昂', '202500203', '培训部', '深圳大学', '2025级', 2027),
    ('m4', '王语桐', '202600104', '', '广东医科大学', '2026级', 2026),
    ('m5', '刘奕辰', '202500205', '硬件部', '广东医科大学', '2025级', None),
    ('m6', '周书言', '202500206', '培训部', '深圳大学', '2025级', 2026),
)


class Appointment(BaseModel):
    """单次批量提交的学员账号。"""

    model_config = ConfigDict(extra='forbid')
    member_ids: list[ID] = Field(min_length=1, max_length=100)


class Assignment(BaseModel):
    """以组合键标识分工，调整时附前次修订。"""

    model_config = ConfigDict(extra='forbid')
    kind: Literal['association', 'camp']
    period: ID
    target: ID
    owner_id: int = Field(ge=1, strict=True)
    expected_revision: int | None = Field(default=None, ge=1, strict=True)


@contextmanager
def _connect(path, *, write=False):
    with closing(sqlite3.connect(path, timeout=5)) as db:
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys = ON')
        with db:
            db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
            yield db


def _seed(path):
    with closing(sqlite3.connect(path)) as db:
        db.executescript('''
            CREATE TABLE IF NOT EXISTS term (
                id INTEGER PRIMARY KEY, member_id TEXT NOT NULL, ended INTEGER NOT NULL DEFAULT 0
            );
            CREATE UNIQUE INDEX IF NOT EXISTS unique_active ON term(member_id) WHERE ended = 0;
            CREATE TABLE IF NOT EXISTS assignment (
                id INTEGER PRIMARY KEY, kind TEXT NOT NULL, period TEXT NOT NULL, target TEXT NOT NULL,
                owner_id INTEGER NOT NULL REFERENCES term(id), revision INTEGER NOT NULL DEFAULT 1,
                UNIQUE(kind, period, target)
            );
        ''')
    with _connect(path, write=True) as db:
        if db.execute('SELECT 1 FROM term LIMIT 1').fetchone():
            return
        db.executemany('INSERT INTO term(member_id, ended) VALUES (?, ?)', [('m5', 0), ('m6', 1)])
        db.execute("INSERT INTO assignment(kind, period, target, owner_id) VALUES ('association','2026级','c',1)")


def _check_write(request: Request, admin: Admin):
    check_origin(request)
    if admin.role != 'super_admin':
        raise HTTPException(403, '需要超级管理员权限')


def _member(row):
    return dict(zip(('id', 'name', 'account', 'department', 'school', 'grade', 'camp_year'), row, strict=True))


def _scope(row):
    target = COURSES[row['target']] if row['kind'] == 'association' else ROOMS[int(row['period'])][row['target']]
    return {**dict(row), 'label': f"{row['period']} · {target}"}


def _validate_scope(body, member):
    if body.kind == 'association':
        if body.period not in GRADES or body.target not in COURSES:
            raise HTTPException(422, '请选择负责年级和正式已发布课程')
        if not member['department']:
            raise HTTPException(422, '负责助教须有当前部门')
        return
    year = next((year for year in ROOMS if str(year) == body.period), None)
    if year is None or body.target not in ROOMS[year]:
        raise HTTPException(422, '请选择该营期的教室')
    if member['camp_year'] != year:
        raise HTTPException(422, '负责助教须属于该营期')


def mount_demo_teaching_assistants(app: FastAPI, store_path: Path) -> None:
    """初始化独立 SQLite 并挂载隔离助教路由。"""
    store_path = Path(store_path)
    _seed(store_path)
    router = APIRouter(prefix='/api/auth/demo-teaching-assistants', include_in_schema=False)
    members = {row[0]: _member(row) for row in MEMBERS}
    write = [Depends(_check_write)]

    @router.get('/options')
    def options(admin: Admin):
        return {'members': list(members.values()), 'grades': GRADES, 'courses': COURSES, 'rooms': ROOMS}

    @router.get('/directory')
    def directory(admin: Admin):
        with _connect(store_path) as db:
            scopes = [_scope(row) for row in db.execute('SELECT * FROM assignment ORDER BY id')]
            terms = [{**members[row['member_id']], 'term_id': row['id'], 'ended': bool(row['ended']),
                      'assignments': [scope for scope in scopes if scope['owner_id'] == row['id']]}
                     for row in db.execute('SELECT * FROM term ORDER BY id')]
        return {'items': terms}

    @router.post('/appointments', dependencies=write)
    def appoint(body: Appointment):
        results = []
        with _connect(store_path, write=True) as db:
            for member_id in dict.fromkeys(body.member_ids):
                if member_id not in members:
                    status = 'ineligible'
                elif db.execute('SELECT 1 FROM term WHERE member_id = ? AND ended = 0', (member_id,)).fetchone():
                    status = 'already_active'
                else:
                    db.execute('INSERT INTO term(member_id) VALUES (?)', (member_id,))
                    status = 'appointed'
                results.append({'member_id': member_id, 'status': status})
        return {'items': results}

    def save(body: Assignment, assignment_id=None):
        with _connect(store_path, write=True) as db:
            owner = db.execute('SELECT member_id FROM term WHERE id = ? AND ended = 0', (body.owner_id,)).fetchone()
            if owner is None:
                raise HTTPException(422, '请选择在任助教')
            _validate_scope(body, members[owner['member_id']])
            if assignment_id is not None:
                current = db.execute('SELECT revision FROM assignment WHERE id = ?', (assignment_id,)).fetchone()
                if current is None or current['revision'] != body.expected_revision:
                    raise HTTPException(409, '分配已变更，请关闭弹窗并重新读取')
            values = (body.kind, body.period, body.target, body.owner_id)
            try:
                if assignment_id is None:
                    cursor = db.execute('INSERT INTO assignment(kind,period,target,owner_id) VALUES (?,?,?,?)', values)
                    assignment_id = cursor.lastrowid
                else:
                    db.execute('UPDATE assignment SET kind=?,period=?,target=?,owner_id=?,revision=revision+1 WHERE id=?',
                               (*values, assignment_id))
            except sqlite3.IntegrityError as error:
                raise HTTPException(409, '该分配范围已有负责人，请从当前负责人行调整') from error
            return _scope(db.execute('SELECT * FROM assignment WHERE id = ?', (assignment_id,)).fetchone())

    @router.post('/assignments', dependencies=write)
    def create_assignment(body: Assignment):
        return save(body)

    @router.put('/assignments/{assignment_id}', dependencies=write)
    def update_assignment(assignment_id: int, body: Assignment):
        return save(body, assignment_id)

    @router.post('/terms/{term_id}/revoke', status_code=204, dependencies=write)
    def revoke(term_id: int):
        with _connect(store_path, write=True) as db:
            result = db.execute('UPDATE term SET ended = 1 WHERE id = ? AND ended = 0', (term_id,))
            if not result.rowcount:
                raise HTTPException(409, '助教已结束任期，请重新读取')
            db.execute('DELETE FROM assignment WHERE owner_id = ?', (term_id,))

    app.include_router(router)
