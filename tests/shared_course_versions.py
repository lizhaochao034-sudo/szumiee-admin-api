"""在独占的本地 PostgreSQL 集群验证 A24–A27 和逐任务编辑兼容性。"""

from concurrent.futures import ThreadPoolExecutor
import json
import os
from uuid import uuid4

from fastapi import FastAPI
from psycopg.errors import ObjectNotInPrerequisiteState

from postgres_fixture import ROOT, migrate_auth, run_isolated
from shared_course_create import ORIGIN, SCHEMA, password_hasher, request

COURSE = "/api/auth/learning/courses/c"
DRAFT = COURSE + "/draft"
VERSIONS = COURSE + "/versions"


def run(db):
    """创建隔离数据，用真实登录和路由验证草稿及版本的事务语义。

    Args:
        db: 仅监听临时 Unix socket 的测试库连接。
    """
    from app.auth.router import router as auth_router
    from app.core.config import Settings
    from app.learning.course import router as courses
    from app.learning.task import router as tasks
    from app.learning.version import router as course_versions

    db.execute(SCHEMA)
    migration = (ROOT / "migrations/shared/course_admin_actor.sql").read_text(encoding="utf-8")
    db.execute(migration)
    db.execute("""
        GRANT SELECT, INSERT ON zg.admin_actor TO course_writer;
        GRANT UPDATE (display_name, last_seen_at) ON zg.admin_actor TO course_writer;
        GRANT INSERT (created_by_admin_actor_id) ON zg.course TO course_writer;
    """)
    # 创建专项的全局章名唯一键仅用于构造失败事务。
    db.execute("ALTER TABLE zg.chapter DROP CONSTRAINT test_conflict")
    db.execute("""
        ALTER TABLE zg.task ADD PRIMARY KEY (course_id, chapter_id, task_id),
            ADD UNIQUE (course_id, chapter_id, pos),
            ADD FOREIGN KEY (course_id, chapter_id) REFERENCES zg.chapter;
        CREATE TABLE zg.todo (task_id text);
        CREATE TABLE zg.task_progress (
            course_id text, chapter_id text, task_id text,
            FOREIGN KEY (course_id, chapter_id, task_id) REFERENCES zg.task ON DELETE CASCADE
        );
        ALTER TABLE zg.course ADD COLUMN material_notes text;
        GRANT SELECT (material_notes) ON zg.course TO course_writer;
        GRANT UPDATE (name, description, material_notes, level, status, updated_at) ON zg.course TO course_writer;
        GRANT UPDATE (name, pos, no), DELETE ON zg.chapter TO course_writer;
        GRANT INSERT, DELETE ON zg.course_material TO course_writer;
        GRANT INSERT, UPDATE, DELETE ON zg.task TO course_writer;
        GRANT SELECT, UPDATE ON zg.todo TO course_writer;
        GRANT SELECT ON zg.task_progress TO course_writer;
        INSERT INTO zg.course (course_id, name, level, status, created_by, created_at, updated_at)
            VALUES ('c', '原课程', '初阶', 'active', 'mapped', now(), now()),
                   ('other', '其他课程', '初阶', 'active', 'mapped', now(), now()),
                   ('a/b', '斜杠编号', '初阶', 'active', 'mapped', now(), now());
        INSERT INTO zg.course_cohort VALUES ('c', '2026-2027', 1);
        INSERT INTO zg.chapter VALUES ('c', 'h', 1, '旧第一章', '01'), ('c', 'h2', 2, '旧第二章', '02');
        INSERT INTO zg.task VALUES ('c', 'h', 't', '原任务', '01', 1, NULL, 30, true, NULL),
            ('c', 'h', 't2', '第二任务', '02', 2, NULL, 30, true, 'required');
        INSERT INTO zg.task_progress VALUES ('c', 'h', 't');
        CREATE TABLE zg.enrollment (course_id text);
        CREATE TABLE zg.route_course (course_id text);
        INSERT INTO zg.enrollment VALUES ('c');
        INSERT INTO zg.route_course VALUES ('c');
        INSERT INTO zg.course_material VALUES ('c', 1, '原资料', 'original.pdf', NULL);
    """)
    migration = (ROOT / 'migrations/shared/admin_course_versions.sql').read_text(encoding='utf-8')
    db.execute(migration)
    db.execute(migration)
    db.execute('GRANT SELECT, INSERT ON zg.admin_course_version TO course_writer')
    migrate_auth()
    app = FastAPI()
    app.state.settings = Settings()
    for router in (auth_router, course_versions.router, courses.router, tasks.router):
        app.include_router(router)
    cookies = {}
    ids = {}
    for role in ('super_admin', 'admin'):
        ids[role] = str(uuid4())
        db.execute("""
            INSERT INTO admin_auth.admin_account (admin_account_id, name, account, password_hash, role)
            VALUES (%s, %s, %s, %s, %s)
        """, (ids[role], role, role, password_hasher.hash('test-only-password'), role))
        _, headers = request(app, 'POST', '/api/auth/login', 200,
                             body={'account': role, 'password': 'test-only-password'})
        cookies[role] = headers[b'set-cookie'].split(b';', 1)[0]

    def call(method, path, status, body=None, *, role='super_admin', origin=ORIGIN, query=b''):
        """通过指定会话访问接口并返回 JSON 正文。"""
        return request(app, method, path, status, body=body, cookie=cookies.get(role, b''),
                       origin=origin, query_string=query)[0]

    prior = call('GET', COURSE, 200)
    assert [chapter['reference_links'] for chapter in prior['chapters']] == [[], []]
    assert call('GET', VERSIONS, 200, role='admin') == {'items': [], 'next_offset': None}
    assert call('GET', COURSE.removesuffix('/c') + '/a/b/versions', 200)['items'] == []
    call('GET', VERSIONS.replace('/c/', '/missing/'), 404)
    call('GET', VERSIONS, 401, role=None)
    publish = {'expected_revision': prior['draft_revision'], 'release_notes': '首次发布'}
    os.environ['LEARNING_COURSE_VERSION_WRITE_ENABLED'] = 'false'
    os.environ['LEARNING_COURSE_VERSION_WRITE_DATABASE_URL'] = os.environ['LEARNING_DATABASE_URL']
    call('POST', VERSIONS, 503, publish)
    os.environ['LEARNING_COURSE_VERSION_WRITE_ENABLED'] = 'true'
    call('POST', VERSIONS, 403, publish, role='admin')
    call('POST', VERSIONS, 403, publish, origin=b'https://wrong.test')
    first = call('POST', VERSIONS, 201, publish)
    first_path = VERSIONS + '/' + first['version_id']
    call('POST', VERSIONS, 409, publish)
    call('GET', first_path.replace('/c/', '/other/'), 404)
    first_detail = call('GET', first_path, 200, role='admin')
    assert first['version_number'] == 1 and first['status'] == 'published'
    assert first_detail['snapshot']['materials'][0]['oss_key'] == 'original.pdf'

    legacy = {'name': '旧接口更新任务', 'description': '保留进度', 'estimated_minutes': 45,
              'counts_toward_progress': True, 'expected_revision': prior['chapters'][0]['tasks'][0]['revision']}
    for invalid in (0, 1441, -1, 1.5, "15", True):
        call('PUT', COURSE + '/chapters/h/tasks/t', 422, dict(legacy, estimated_minutes=invalid))
    edited = call('PUT', COURSE + '/chapters/h/tasks/t', 200, legacy)
    assert edited['estimated_minutes'] == 45
    after_task = call('GET', COURSE, 200)
    assert prior['draft_revision'] != after_task['draft_revision']
    call('POST', VERSIONS, 409, publish)
    copy_path = COURSE + '/copy'
    call('POST', copy_path, 403, role='admin')
    call('POST', copy_path, 403, origin=b'https://wrong.test')
    call('POST', copy_path.replace('/c/', '/missing/'), 404)
    copied = call('POST', copy_path, 201)
    assert copied['status'] == 'draft' and copied['name'] == '原课程（副本）'
    creator = db.execute("""
        SELECT c.created_by, a.auth_mode, a.source_admin_id
        FROM zg.course c JOIN zg.admin_actor a ON a.admin_actor_id = c.created_by_admin_actor_id
        WHERE c.course_id = %s
    """, (copied['course_id'],)).fetchone()
    assert creator == (None, 'local', ids['super_admin'])
    assert copied['periods'] == prior['periods'] and copied['materials'] == prior['materials']
    for original, target in zip(after_task['chapters'], copied['chapters'], strict=True):
        assert original['chapter_id'] != target['chapter_id'] and original['name'] == target['name']
        for original_task, target_task in zip(original['tasks'], target['tasks'], strict=True):
            assert original_task['task_id'] != target_task['task_id']
            keys = original_task.keys() - {'task_id', 'revision'}
            assert {key: original_task[key] for key in keys} == {key: target_task[key] for key in keys}
    cid = copied['course_id']
    copied_path = COURSE.removesuffix('/c') + '/' + cid
    assert call('GET', copied_path, 200) == copied
    assert call('GET', copied_path + '/versions', 200)['items'] == []
    assert call('GET', COURSE, 200) == after_task
    for table in ('enrollment', 'route_course', 'task_progress'):
        assert db.execute(f'SELECT course_id FROM zg.{table}').fetchall() == [('c',)]
    catalog = {item['course_id']: item for item in call('GET', COURSE.removesuffix('/c'), 200)['items']}
    assert catalog['c']['latest_version_number'] == 1 and catalog[cid]['latest_version_number'] is None
    copied_release = call('POST', copied_path + '/versions', 201, {'expected_revision': copied['draft_revision']})
    promoted = call('GET', copied_path, 200)
    assert promoted['status'] == 'active' and copied_release['draft_revision'] == promoted['draft_revision']
    assert copied_release['version_number'] == 1
    call('POST', copied_path + '/versions', 409, {'expected_revision': promoted['draft_revision']})
    clean = {key: edited[key] for key in ('task_id', 'name', 'description', 'estimated_minutes', 'counts_toward_progress')}
    sibling = dict(clean, task_id='t2', name='第二任务', estimated_minutes=1440)
    draft = {'expected_revision': prior['draft_revision'], 'name': '新课程', 'description': '中文说明', 'level': '中阶',
             'chapters': [{'chapter_id': 'h2', 'name': '调整到前面', 'tasks': []},
                          {'chapter_id': 'h', 'name': '调整到后面', 'tasks': [sibling, clean]},
                          {'name': '新章节', 'tasks': [{'name': '新任务', 'estimated_minutes': None,
                                                       'counts_toward_progress': False}]}],
             'materials': [{'name': '更新资料', 'url': 'https://example.test/course.pdf'}]}
    call('PUT', DRAFT, 409, draft)
    draft['expected_revision'] = after_task['draft_revision']
    call('PUT', DRAFT, 422, dict(draft, materials=[{'name': '不安全', 'url': 'javascript:alert(1)'}]))
    call('PUT', DRAFT, 422, dict(draft, chapters=[dict(draft['chapters'][1], chapter_id='unknown')]))
    # 时长无效时不得保存课程名、任务次序或部分字段。
    new_chapter = draft['chapters'][2]
    new_task, = new_chapter['tasks']
    without_estimate = {key: value for key, value in new_task.items() if key != 'estimated_minutes'}
    invalid_tasks = [without_estimate, *(
        dict(new_task, estimated_minutes=value) for value in (0, -1, 1441, '15', 1.5, True)
    )]
    for invalid_task in invalid_tasks:
        chapters = [*draft['chapters'][:2], dict(new_chapter, tasks=[invalid_task])]
        call('PUT', DRAFT, 422, dict(draft, chapters=chapters))
    assert call('GET', COURSE, 200) == after_task
    saved = call('PUT', DRAFT, 200, dict(draft, material_notes='  阅读配套材料  '))
    assert saved['material_notes'] == '阅读配套材料'
    assert [chapter['chapter_id'] for chapter in saved['chapters'][:2]] == ['h2', 'h']
    assert [task['task_id'] for task in saved['chapters'][1]['tasks']] == ['t2', 't']
    assert saved['chapters'][1]['tasks'][0]['estimated_minutes'] == 1440
    assert saved['chapters'][2]['tasks'][0]['estimated_minutes'] == 0
    assert saved['name'] == '新课程' and saved['periods'] == ['2026-2027']
    assert saved['chapters'][1]['tasks'][1]['requirement'] is None
    assert call('GET', COURSE, 200) == saved
    call('PUT', COURSE + '/chapters/h/tasks/t', 409, legacy)
    assert call('GET', first_path, 200) == first_detail
    call('PUT', DRAFT, 409, dict(draft, expected_revision=saved['draft_revision'], chapters=[]))
    assert call('GET', COURSE, 200) == saved
    assert db.execute('SELECT count(*) FROM zg.task_progress').fetchone() == (1,)

    def release(_):
        """竞争同一个发行请求，断言仅一次事务成功。"""
        return call('POST', VERSIONS, (201, 409), {'expected_revision': saved['draft_revision']})

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(release, range(2)))
    second, = [item for item in outcomes if 'version_number' in item]
    assert second['version_number'] == 2
    assert call('GET', VERSIONS, 200, query=b'limit=1') == {'items': [second], 'next_offset': 1}
    assert call('GET', VERSIONS, 200, query=b'limit=1&offset=1') == {'items': [first], 'next_offset': None}
    assert call('GET', VERSIONS, 200, query=b'offset=2') == {'items': [], 'next_offset': None}
    # 已发布章节仍有任务引用，拒绝整笔删除；新建未发布章节可移除。
    material = saved['materials'][0]
    failure = call('PUT', DRAFT, 409, dict(draft, expected_revision=saved['draft_revision'],
                                            chapters=draft['chapters'][:2], materials=[material]))
    assert failure['detail'] == '任务已被发布版本引用，无法删除'
    assert call('GET', COURSE, 200) == saved
    snapshot = call('GET', VERSIONS + '/' + second['version_id'], 200)['snapshot']
    assert len(snapshot['chapters']) == 3 and snapshot['material_notes'] == '阅读配套材料'
    existing_chapters = [*draft['chapters'][:2], dict(new_chapter,
                         chapter_id=saved['chapters'][2]['chapter_id'], tasks=[dict(new_chapter['tasks'][0],
                         task_id=saved['chapters'][2]['tasks'][0]['task_id'])])]
    never_published = dict(new_chapter, name='未发布章节')
    added = call('PUT', DRAFT, 200, dict(draft, expected_revision=saved['draft_revision'],
                                         chapters=[*existing_chapters, never_published], materials=[material]))
    assert len(added['chapters']) == 4
    added_id = added['chapters'][3]['chapter_id']
    removed = call('PUT', DRAFT, 200, dict(draft, expected_revision=added['draft_revision'],
                                           chapters=existing_chapters, materials=[material]))
    assert len(removed['chapters']) == 3 and removed['material_notes'] == '阅读配套材料'
    assert db.execute('SELECT 1 FROM zg.chapter WHERE course_id = %s AND chapter_id = %s',
                      ('c', added_id)).fetchone() is None
    for statement in ('UPDATE zg.admin_course_version SET name = name', 'DELETE FROM zg.admin_course_version',
                      'TRUNCATE zg.admin_course_version'):
        try:
            db.execute(statement)
        except ObjectNotInPrerequisiteState:
            continue
        raise AssertionError('数据库必须阻止改写已发布课程版本')

    # 两个写入口都依赖完整读取发布版本；缺权限应 503 整笔回滚，不能误判为无引用。
    chapter_h = next(chapter for chapter in removed['chapters'] if chapter['chapter_id'] == 'h')
    task_t2 = next(task for task in chapter_h['tasks'] if task['task_id'] == 't2')
    trimmed_h = dict(existing_chapters[1], tasks=[task for task in existing_chapters[1]['tasks'] if task['task_id'] != 't2'])
    blocked = dict(draft, expected_revision=removed['draft_revision'],
                   chapters=[existing_chapters[0], trimmed_h, existing_chapters[2]], materials=[material])
    db.execute('REVOKE SELECT ON zg.admin_course_version FROM course_writer')
    try:
        call('DELETE', COURSE + '/chapters/h/tasks/t2', 503, {'expected_revision': task_t2['revision']})
        call('PUT', DRAFT, 503, blocked)
    finally:
        db.execute('GRANT SELECT ON zg.admin_course_version TO course_writer')
    assert call('GET', COURSE, 200) == removed

    check_reference_links(db, call, ids['super_admin'])
    check_chapter_library(db, call)


def check_reference_links(db, call, publisher):
    """验证旧库兼容、链接校验及保存、发布、复制的独立性。"""
    path = COURSE.removesuffix('/c') + '/other'
    draft_path = path + '/draft'
    db.execute("UPDATE zg.course SET updated_at = '2026-01-01T00:00:00Z' WHERE course_id = 'other'")
    db.execute("INSERT INTO zg.chapter VALUES ('other', 'legacy', 1, '参考章', '01')")
    before = call('GET', path, 200)
    # 此固定令牌取自未包含 reference_links 的旧草稿正文。
    assert before['draft_revision'] == '3d07407304f238d528bad9de9c1d519e796921b57b4cc8cddc7cd217796ac01e'
    assert before['chapters'][0]['reference_links'] == []
    old_snapshot = {key: value for key, value in before.items() if key != 'draft_revision'}
    del old_snapshot['chapters'][0]['reference_links']
    legacy_version = uuid4()
    db.execute("""
        INSERT INTO zg.admin_course_version
            (course_id, version_id, version_number, draft_revision, name, snapshot, published_by)
        VALUES ('other', %s, 1, %s, '其他课程', %s::jsonb, %s)
    """, (legacy_version, before['draft_revision'], json.dumps(old_snapshot), publisher))
    legacy_path = f'{path}/versions/{legacy_version}'
    assert call('GET', legacy_path, 200)['snapshot']['chapters'][0]['reference_links'] == []

    chapter = {'chapter_id': 'legacy', 'name': '参考章', 'tasks': []}
    draft = {'expected_revision': before['draft_revision'], 'name': before['name'],
             'description': None, 'level': '初阶', 'materials': [], 'chapters': [chapter]}
    links = [
        {'name': '实验指南', 'url': 'https://example.test/guide?q=1#setup', 'description': '阅读第一节'},
        {'name': 'a' * 180, 'url': 'http://example.test/' + 'x' * (2048 - len('http://example.test/')),
         'description': '例' * 1000},
        {'name': '资源列表', 'url': 'https://example.test/'},
    ]
    assert call('PUT', draft_path, 200, draft)['draft_revision'] == before['draft_revision']
    assert call('PUT', draft_path, 200, dict(draft, chapters=[dict(chapter, reference_links=[])]))[
        'draft_revision'
    ] == before['draft_revision']
    call('PUT', draft_path, 503, dict(draft, name='不应保存', chapters=[dict(chapter, reference_links=links)]))
    assert call('GET', path, 200)['draft_revision'] == before['draft_revision']
    assert call('GET', path, 200)['name'] == before['name']

    migration = (ROOT / 'migrations/shared/admin_chapter_reference_links.sql').read_text(encoding='utf-8')
    db.execute(migration)
    db.execute(migration)
    db.execute('GRANT SELECT (reference_links), UPDATE (reference_links) ON zg.chapter TO course_writer')
    assert call('GET', path, 200)['draft_revision'] == before['draft_revision']
    call('POST', path + '/versions', 409, {'expected_revision': before['draft_revision']})
    for invalid in (None, {}, [links[0]] * 101, [dict(links[0], name=' ')],
                    [dict(links[0], name='a' * 181)], [dict(links[1], url=links[1]['url'] + 'x')],
                    [dict(links[0], description='例' * 1001)], [dict(links[0], description=None)],
                    [dict(links[0], url='javascript:alert(1)')], [dict(links[0], url='https://')],
                    [dict(links[0], url='https://name@example.test')],
                    [dict(links[0], url='https://example.test/has space')]):
        call('PUT', draft_path, 422, dict(draft, chapters=[dict(chapter, reference_links=invalid)]))
    assert call('GET', path, 200)['draft_revision'] == before['draft_revision']
    saved_body = dict(draft, chapters=[dict(chapter, reference_links=links),
                                     {'name': '新建章', 'tasks': [], 'reference_links': [links[2]]}])
    saved = call('PUT', draft_path, 200, saved_body)
    assert saved['draft_revision'] != before['draft_revision']
    assert [item['reference_links'] for item in saved['chapters']] == [links, [links[2]]]
    assert call('GET', path, 200) == saved
    call('PUT', draft_path, 409, saved_body)
    saved_revision = {'expected_revision': saved['draft_revision']}
    untouched_chapters = [chapter, {'chapter_id': saved['chapters'][1]['chapter_id'], 'name': '新建章', 'tasks': []}]
    untouched = dict(draft, **saved_revision, chapters=untouched_chapters)
    assert call('PUT', draft_path, 200, untouched) == saved

    published = call('POST', path + '/versions', 201, saved_revision)
    version_path = path + '/versions/' + published['version_id']
    copied = call('POST', path + '/copy', 201)
    assert copied['chapters'][0]['chapter_id'] != chapter['chapter_id']
    assert [item['reference_links'] for item in copied['chapters']] == [links, [links[2]]]
    cleared = call('PUT', draft_path, 200, dict(untouched, chapters=[dict(chapter, reference_links=[]),
                                                                   untouched_chapters[1]]))
    assert cleared['chapters'][0]['reference_links'] == []
    assert cleared['chapters'][1]['reference_links'] == [links[2]]
    assert cleared['draft_revision'] != saved['draft_revision']
    assert call('GET', path, 200) == cleared
    assert call('GET', version_path, 200)['snapshot']['chapters'][0]['reference_links'] == links
    assert call('GET', legacy_path, 200)['snapshot']['chapters'][0]['reference_links'] == []
    copied_path = COURSE.removesuffix('/c') + '/' + copied['course_id']
    assert call('GET', copied_path, 200) == copied


def check_chapter_library(db, call):
    """验证固定资料的旧库、权限、上限及章节级联清理。"""
    path = COURSE.removesuffix('/c') + '/other'
    before = call('GET', path, 200)
    chapters = [{'chapter_id': chapter['chapter_id'], 'name': chapter['name'], 'tasks': []}
                for chapter in before['chapters']]
    draft = {'expected_revision': before['draft_revision'], 'name': before['name'],
             'description': None, 'level': '初阶', 'materials': [], 'chapters': chapters}
    file_id, hidden_id = str(uuid4()), str(uuid4())
    binding = {'library_file_id': file_id, 'library_content_version': 1}
    pending = dict(draft, chapters=[dict(chapters[0], library_materials=[binding]), chapters[1]])
    assert all(chapter['library_materials'] == [] for chapter in before['chapters'])
    call('PUT', path + '/draft', 503, pending)
    for migration in ('admin_library_folders.sql', 'admin_library.sql', 'admin_chapter_library_material.sql'):
        db.execute((ROOT / 'migrations/shared' / migration).read_text(encoding='utf-8'))
    db.execute('GRANT SELECT, DELETE, INSERT ON zg.admin_chapter_library_material TO course_writer')
    db.execute('GRANT SELECT ON zg.admin_library_file_version, zg.admin_library_file TO course_writer')
    db.execute('GRANT UPDATE (version) ON zg.admin_library_file TO course_writer')
    for identifier, purpose in ((file_id, 'general'), (hidden_id, 'template')):
        with db.transaction():
            db.execute("""
                INSERT INTO zg.admin_library_file (file_id, owner_id, title, purpose)
                VALUES (%s, 'fixture', '资料标题', %s)
            """, (identifier, purpose))
            db.execute("""
                INSERT INTO zg.admin_library_file_version
                    (file_id, content_version, filename, media_type, size_bytes, content, actor_id)
                VALUES (%s, 1, 'material.txt', 'application/octet-stream', 1, 'a'::bytea, 'fixture')
            """, (identifier,))
    db.execute((ROOT / 'migrations/shared/admin_course_library_material.sql').read_text(encoding='utf-8'))
    append_path = COURSE + '/draft/materials'
    current_course = call('GET', COURSE, 200)
    payload = dict(binding, expected_revision=current_course['draft_revision'], name='固定课件')
    call('POST', append_path, 403, payload, role='admin')
    call('POST', append_path, 403, payload, origin=b'https://wrong.test')
    call('POST', append_path, 404, dict(payload, library_content_version=2))
    call('POST', append_path, 404, dict(payload, library_file_id=hidden_id))
    appended = call('POST', append_path, 200, payload)
    assert appended['materials'][:-1] == current_course['materials']
    assert appended['materials'][-1] == dict(binding, name='固定课件', oss_key=None, url=None)
    assert appended['chapters'] == current_course['chapters']
    assert appended['draft_revision'] != current_course['draft_revision']
    call('POST', append_path, 409, payload)
    assert call('POST', append_path, 200, dict(payload, expected_revision=appended['draft_revision'])) == appended
    assert call('GET', COURSE, 200) == appended

    for bindings, status in (([dict(binding, library_content_version=2)], 404),
                             ([dict(binding, library_file_id=hidden_id)], 404),
                             ([binding, dict(binding, library_content_version=2)], 422)):
        call('PUT', path + '/draft', status,
             dict(draft, chapters=[dict(chapters[0], library_materials=bindings), chapters[1]]))
    assert call('GET', path, 200) == before
    saved = call('PUT', path + '/draft', 200, pending)
    assert saved['chapters'][0]['library_materials'] == [dict(binding, name='material.txt')]
    current = dict(draft, expected_revision=saved['draft_revision'])
    assert call('PUT', path + '/draft', 200, current) == saved
    links = [{'name': str(index), 'url': 'https://example.test/'} for index in range(100)]
    call('PUT', path + '/draft', 422, dict(current, chapters=[dict(chapters[0], reference_links=links), chapters[1]]))
    copied = call('POST', path + '/copy', 201)
    assert copied['chapters'][0]['library_materials'] == saved['chapters'][0]['library_materials']
    removed = call('PUT', path + '/draft', 200, dict(current, chapters=[chapters[1]]))
    assert len(removed['chapters']) == 1 and removed['chapters'][0]['library_materials'] == []
    assert db.execute("SELECT count(*) FROM zg.admin_chapter_library_material WHERE course_id = 'other'").fetchone()[0] == 0


if __name__ == '__main__':
    run_isolated(run, task_write=True)

