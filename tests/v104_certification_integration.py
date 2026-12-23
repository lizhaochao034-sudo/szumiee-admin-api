"""在综合验收样例中为认证终审和人工授级提供独立的临时写入权限。"""

import argparse
import json
import os
from hashlib import sha256
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlencode

from fastapi import FastAPI, Request
from postgres_fixture import ROOT, run_isolated
from shared_course_create import request
import v104_acceptance_sample as acceptance
from v104_fixture_records import SAMPLE_PDF

from app.auth.dependencies import current_admin
from app.certification.commands import router as commands
from app.certification.manual_award_batches import router as manualAwardBatches

PREFIX = '/api/auth/certification'
AWARDS = PREFIX + '/manual-awards'
BATCH = AWARDS + '/batch'
PREVIEW = BATCH + '/preview'
SAMPLE_AWARD_LEVEL = '卓越'
SAMPLE_AWARD_CERTIFICATES = {
    'c': '00000000-0000-4000-8000-000000005175',
    'd': '00000000-0000-4000-8000-000000005176',
}
MISSING_CERTIFICATE = '00000000-0000-4000-8000-000000005177'


class CertificationWrites:
    """仅将认证写入口分派给认证子应用，沿用主应用的真实本地会话。"""

    def __init__(self, app, certification):
        self.app = app
        self.certification = certification

    async def __call__(self, scope, receive, send):
        path = scope.get('path', '')
        if scope.get('method') == 'POST' and (
            path in (PREFIX + '/reviews', BATCH, PREVIEW) or
            (path.startswith(PREFIX + '/applications/') and path.endswith('/returns'))
        ):
            await self.certification(dict(scope), receive, send)
            return
        await self.app(scope, receive, send)


def seedIntegratedCertification(db):
    """登记申请证据，返回两套专用临时写入连接地址。"""
    if not str(db.info.host).startswith('/tmp/zg-regression-') or db.info.dbname != 'postgres':
        raise RuntimeError('认证验收写入仅允许临时 PostgreSQL socket')
    for migration in ('admin_certification_course_evidence.sql', 'admin_manual_certification_award_batches.sql'):
        db.execute((ROOT / 'migrations/shared' / migration).read_text(encoding='utf-8'))
    db.execute("""
        INSERT INTO zg.certification_course_evidence VALUES
            ('pending-a', 1, 'C 语言', '已完成', '优秀', '报告审核员甲', '助教甲', '满足要求'),
            ('pending-a', 2, '51 设计焊接', '已完成', '合格', '报告审核员乙', '助教乙', '满足要求'),
            ('pending-c', 1, 'QT 上位机', '已完成', NULL, NULL, '助教乙', NULL),
            ('pending-e', 1, 'STM32 学习', '进行中', '待复审', NULL, '助教甲', '待补充');
        CREATE ROLE v104_certification_writer LOGIN;
        GRANT USAGE ON SCHEMA zg TO v104_certification_writer;
        GRANT SELECT ON zg.certification TO v104_certification_writer;
        GRANT SELECT (admin_account_id, name, role) ON zg.admin_account TO v104_certification_writer;
        GRANT SELECT, INSERT ON zg.admin_certification_audit TO v104_certification_writer;
        GRANT UPDATE (status, admin_id, admin_name, admin_at, reject_reason, rejected_by, rejected_at)
            ON zg.certification TO v104_certification_writer;
        GRANT SELECT ON zg.certification_course_evidence TO acceptance_writer;
        CREATE ROLE v104_manual_award_writer LOGIN;
        GRANT USAGE ON SCHEMA zg TO v104_manual_award_writer;
        GRANT SELECT (admin_account_id, name, role) ON zg.admin_account TO v104_manual_award_writer;
        GRANT SELECT (account_id, personal, achievements), UPDATE (personal, achievements)
            ON zg.account TO v104_manual_award_writer;
        GRANT SELECT, UPDATE (ended_at) ON zg.account_term TO v104_manual_award_writer;
        GRANT SELECT, INSERT ON zg.certification, zg.admin_manual_certification_award_batch,
            zg.admin_manual_certification_award_batch_item TO v104_manual_award_writer;
    """)
    query = urlencode({'host': db.info.host, 'port': db.info.port})
    return (
        f'postgresql://v104_certification_writer@/postgres?{query}',
        f'postgresql://v104_manual_award_writer@/postgres?{query}',
    )


def seedManualAwardFiles(directory: Path):
    """为每位样例学员生成绑定账号、等级及 PDF 摘要的出具方清单。"""
    samplePdf = (directory / SAMPLE_PDF).read_bytes()
    # 替换同长度的标题，保留 PDF 对象偏移量。
    for accountId, certificateId in SAMPLE_AWARD_CERTIFICATES.items():
        pdf = samplePdf.replace(
            b'Sample Learning Certificate', f'Sample Certificate Pupil #{accountId}'.encode('ascii'),
        )
        (directory / f'{certificateId}.pdf').write_bytes(pdf)
        manifest = {'account_id': accountId, 'level': SAMPLE_AWARD_LEVEL, 'sha256': sha256(pdf).hexdigest()}
        (directory / f'{certificateId}.json').write_text(json.dumps(manifest, ensure_ascii=False), encoding='utf-8')


def mountIntegratedCertification(app, reviewWriterUrl, awardWriterUrl):
    """仅为 5175 验收应用的认证写入口启用专用连接。"""
    os.environ['CERTIFICATION_WRITE_ENABLED'] = 'true'
    os.environ['CERTIFICATION_DATABASE_URL'] = reviewWriterUrl
    os.environ['CERTIFICATION_MANUAL_AWARD_WRITE_ENABLED'] = 'true'
    os.environ['CERTIFICATION_MANUAL_AWARD_DATABASE_URL'] = awardWriterUrl
    certification = FastAPI(openapi_url=None)
    certification.state.settings = app.state.settings.model_copy(update={'auth_mode': 'shared'})

    def verifyLocalSession(childRequest: Request):
        localRequest = Request(dict(childRequest.scope, app=app))
        return current_admin(localRequest)

    certification.dependency_overrides[current_admin] = verifyLocalSession
    certification.include_router(commands)
    certification.include_router(manualAwardBatches, prefix=PREFIX)
    app.add_middleware(CertificationWrites, certification=certification)


def verifyIntegration(app, db):
    """验证同一真实本地会话可管理管理员并写入隔离的终审库。"""
    origin = acceptance.ORIGIN.encode()
    body = {'account': 'sampleadmin', 'password': 'SampleV104-2026!'}
    _, headers = request(app, 'POST', '/api/auth/login', 200, body=body, origin=origin)
    cookie = headers[b'set-cookie'].split(b';', 1)[0]
    request(app, 'GET', '/api/auth/admin-accounts', 200, cookie=cookie)
    courseRefs = db.execute("""
        SELECT DISTINCT course_id, course_version_id FROM zg.route_course ORDER BY course_id
    """).fetchall()
    assert len(courseRefs) == 6
    assert ('a', acceptance.VERSION) in [(courseId, str(versionId)) for courseId, versionId in courseRefs]
    for courseId, versionId in courseRefs:
        path = f'/api/auth/learning/courses/{courseId}/versions/{versionId}'
        version, _ = request(app, 'GET', path, 200, cookie=cookie)
        snapshot = version['snapshot']
        assert version['version_id'] == str(versionId)
        assert version['course_id'] == snapshot['course_id'] == courseId
        assert version['name'] == snapshot['name'] and snapshot['chapters']
        assert all(chapter['tasks'] for chapter in snapshot['chapters'])

    detailPath = PREFIX + '/applications/pending-a'
    detail, _ = request(app, 'GET', detailPath, 200, cookie=cookie)
    assert [row['course_name'] for row in detail['course_evidence']] == ['C 语言', '51 设计焊接']
    reviews = PREFIX + '/reviews'
    body = {'items': [{'application_id': 'pending-a', 'stage': 'admin_review',
                       'expected_status': 'minister_approved', 'decision': 'approve'}]}
    request(app, 'POST', reviews, 401, body=body, origin=origin)
    request(app, 'POST', reviews, 403, body=body, cookie=cookie, origin=b'https://other.example')
    result, _ = request(app, 'POST', reviews, 200, body=body, cookie=cookie, origin=origin)
    assert result['items'][0]['status'] == 'processing'
    returns = PREFIX + '/applications/pending-e/returns'
    body = {'stage': 'admin_review', 'expected_status': 'minister_approved', 'reason': '补交实验报告'}
    result, _ = request(app, 'POST', returns, 200, body=body, cookie=cookie, origin=origin)
    assert result['status'] == 'rejected'
    updated, _ = request(app, 'GET', detailPath, 200, cookie=cookie)
    assert updated['course_evidence'] == detail['course_evidence'] and updated['final_review_audit']['action'] == 'approve'
    request(app, 'GET', '/api/auth/admin-accounts', 200, cookie=cookie)
    assert app.state.settings.auth_mode == 'local'
    verifyManualAwards(app, db, cookie, origin)
    print('认证终审、批量人工授级与本地管理员会话集成检查通过')


def verifyManualAwards(app, db, cookie, origin):
    """通过真实会话验证逐人证书核验、批次原子性及幂等重放。"""
    validItems = [
        {'account_id': accountId, 'certificate_id': SAMPLE_AWARD_CERTIFICATES[accountId]}
        for accountId in ('d', 'c')
    ]
    body = {'level': SAMPLE_AWARD_LEVEL, 'evidence': '5175 人工授级验收', 'items': validItems}
    submit = body | {'idempotency_key': '00000000-0000-4000-8000-000000005178'}
    _, headers = request(
        app, 'POST', '/api/auth/login', 200,
        body={'account': 'sampleops', 'password': 'SampleV104-2026!'}, origin=origin,
    )
    opsCookie = headers[b'set-cookie'].split(b';', 1)[0]
    for path, payload in ((PREVIEW, body), (BATCH, submit)):
        request(app, 'POST', path, 401, body=payload, origin=origin)
        request(app, 'POST', path, 403, body=payload, cookie=opsCookie, origin=origin)
        request(app, 'POST', path, 403, body=payload, cookie=cookie, origin=b'https://other.example')

    wrong = {'account_id': 'b', 'certificate_id': SAMPLE_AWARD_CERTIFICATES['d']}
    missing = {'account_id': 'b', 'certificate_id': MISSING_CERTIFICATE}
    preview, _ = request(
        app, 'POST', PREVIEW, 200, cookie=cookie, origin=origin,
        body=body | {'items': [wrong, validItems[1]]},
    )
    assert [(row['account_id'], row['eligible']) for row in preview['items']] == [
        ('b', False), ('c', True),
    ]
    assert preview['items'][0]['message'] and preview['items'][1]['message'] is None
    preview, _ = request(
        app, 'POST', PREVIEW, 200, cookie=cookie, origin=origin,
        body=body | {'items': [missing]},
    )
    assert preview['items'][0]['account_id'] == 'b' and not preview['items'][0]['eligible']
    assert preview['items'][0]['message']

    failure, _ = request(
        app, 'POST', BATCH, 409, cookie=cookie, origin=origin,
        body=submit | {'items': [validItems[1], {'account_id': 'd', 'certificate_id': MISSING_CERTIFICATE}]},
    )
    assert failure['detail']['account_id'] == 'd' and failure['detail']['message'], failure
    preview, _ = request(app, 'POST', PREVIEW, 200, body=body, cookie=cookie, origin=origin)
    assert preview['items'] == [
        {'account_id': item['account_id'], 'eligible': True, 'message': None} for item in validItems
    ]
    # 让最后一项审计写入在真实数据库中失败，通过 HTTP 回读检查回滚。
    db.execute("""
        ALTER TABLE zg.admin_manual_certification_award_batch_item
            ADD CONSTRAINT sample_abort_second_award CHECK (account_id <> 'd')
    """)
    try:
        request(app, 'POST', BATCH, 503, body=submit, cookie=cookie, origin=origin)
    finally:
        db.execute("""
            ALTER TABLE zg.admin_manual_certification_award_batch_item
                DROP CONSTRAINT sample_abort_second_award
        """)
    catalog = PREFIX + '/certificates'
    levelFilter = urlencode({'level': SAMPLE_AWARD_LEVEL}).encode()
    empty, _ = request(app, 'GET', catalog, 200, cookie=cookie, query_string=levelFilter)
    assert not empty['items']

    result, _ = request(app, 'POST', BATCH, 201, body=submit, cookie=cookie, origin=origin)
    assert [
        {key: row[key] for key in ('account_id', 'certificate_id', 'level', 'status')}
        for row in result['items']
    ] == [item | {'level': SAMPLE_AWARD_LEVEL, 'status': 'passed'} for item in validItems]
    replay, _ = request(app, 'POST', BATCH, 201, body=submit, cookie=cookie, origin=origin)
    assert replay == result
    issued, _ = request(app, 'GET', catalog, 200, cookie=cookie, query_string=levelFilter)
    assert {row['account_id']: row['certificate_id'] for row in issued['items']} == SAMPLE_AWARD_CERTIFICATES
    request(
        app, 'POST', BATCH, 409, cookie=cookie, origin=origin,
        body=submit | {'evidence': '使用同一幂等键提交不同依据'},
    )


def main():
    """在综合验收样例启动监听前，直接回归其 HTTP 接口。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    parser.parse_args()

    def checkSample(db):
        def checkServer(app, *, host, port):
            verifyIntegration(app, db)

        with patch.object(acceptance.uvicorn, 'run', checkServer):
            acceptance.serveSample(db)

    run_isolated(checkSample, learning_user='progress_reader')


if __name__ == '__main__':
    main()
