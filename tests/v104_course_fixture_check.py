"""用私有课程快照回归隔离验收库的课程、作业和演示统计。"""

import json
from pathlib import Path
import sys

from postgres_fixture import run_isolated
from shared_assignment_write import call
from shared_course_create import request
from v104_acceptance_sample import VERSION, seedLearning, seedOverview
from v104_fixture_course import seedRealCourse
from v104_fixture_people import seedPeople
from app.auth.dependencies import current_admin
from app.auth.schemas import Identity

LEARNING = '/api/auth/learning'
COURSE = LEARNING + '/courses/a'
STATS = LEARNING + '/progress/released-course-stats'


def checkFixture(db, snapshotPath: Path) -> None:
    """用线上同款管理接口验证本地导入，并比较导入前后的演示统计。"""
    from app.main import app

    seedLearning(db)
    seedOverview(db)
    seedPeople(db)
    db.execute('GRANT SELECT ON ALL TABLES IN SCHEMA zg TO progress_reader')
    db.execute('ANALYZE')
    snapshot = json.loads(snapshotPath.read_text(encoding='utf-8'))
    app.dependency_overrides[current_admin] = lambda: Identity(id='fixture', name='验收', role='super_admin')
    try:
        before, _ = request(app, 'GET', STATS, 200, query_string=b'route_id=a')
        seedRealCourse(db, snapshotPath)
        after, _ = request(app, 'GET', STATS, 200, query_string=b'route_id=a')
        assert before == after
        assert db.execute("SELECT count(*) FROM zg.route_course WHERE course_id = 'a'").fetchone() == (2,)
        assert db.execute("SELECT count(*) FROM zg.enrollment_data WHERE course_id = 'a'").fetchone() == (5,)
        course, _ = request(app, 'GET', COURSE, 200)
        version, _ = request(app, 'GET', COURSE + '/versions/' + VERSION, 200)
        assert version['snapshot']['chapters'] == course['chapters']
        assert version['draft_revision'] == course['draft_revision']
        assert course['description'] == snapshot['course']['description']
        assert [chapter['chapter_id'] for chapter in course['chapters']] == [
            chapter['chapter_id'] for chapter in snapshot['chapters']
        ]
        assert {task['task_id']: task['description'] for chapter in course['chapters'] for task in chapter['tasks']} == {
            task['task_id']: task['description'] for task in snapshot['tasks']
        }
        assert [row['url'] for row in course['materials']] == [row['url'] for row in snapshot['materials']]
        student, _ = request(app, 'GET', LEARNING + '/progress/students/a', 200)
        progress = next(row for row in student['courses'] if row['id'] == 'a')
        assert progress['state'] == 'learning' and progress['percent'] == progress['requiredPercent'] == 50
        assert progress['versionId'] == VERSION
        assignments, _ = request(app, 'GET', COURSE + '/assignments', 200)
        assert [row['assignment_id'] for row in assignments['items']] == [
            row['assignment_id'] for row in snapshot['assignments']
        ]
        for index, assignment in enumerate(assignments['items']):
            assert assignment['description'] == snapshot['assignments'][index]['description']
            refs = [assignment['requirement_pdf'], *assignment['attachments']]
            for ref in filter(None, refs):
                file = next(row for row in snapshot['files'] if row['file_id'] == ref['file_id'])
                assert call(app, 'GET', ref['download_url'], 200) == bytes.fromhex(file['payload_hex'])
        assert len(snapshot['files']) > 0
    finally:
        app.dependency_overrides.pop(current_admin, None)


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('用法：python tests/v104_course_fixture_check.py /tmp/私有目录/course.json')
    run_isolated(lambda db: checkFixture(db, Path(sys.argv[1])), learning_user='progress_reader')
    print('真实课程、发布版本、作业附件、演示学习统计核对通过。')
