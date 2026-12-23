"""为认证工作台提供真实共享登录、终审写入和课程证据的临时 PostgreSQL 样例。"""

import argparse
import os
from urllib.parse import urlencode
from uuid import uuid4

import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from postgres_fixture import ROOT, run_isolated
from shared_course_create import request
from certification_commands_postgres import PREFIX, RETURN, RETURN_BODY, seed_review

from app.auth.router import router as auth_router
from app.certification.commands import router as command_router
from app.certification.router import router as read_router
from app.core.config import Settings
from app.core.security import password_hasher

ORIGIN = 'http://localhost:5175'
PORT = 8074
LOGIN = {'account': 'certdemo', 'password': 'SampleCert-2026!'}


def buildFixture(db, origin):
    """在独占临时库中准备认证数据，装配生产登录和认证路由。"""
    seed_review(db)
    for name in ('admin_certification_audit.sql', 'admin_certification_course_evidence.sql'):
        db.execute((ROOT / 'migrations/shared' / name).read_text())
    db.execute("""
        CREATE ROLE certification_demo_reader LOGIN;
        CREATE ROLE certification_demo_writer LOGIN;
        CREATE ROLE certification_demo_login LOGIN;
        GRANT USAGE ON SCHEMA zg TO certification_demo_reader, certification_demo_writer, certification_demo_login;
        GRANT SELECT ON zg.admin_account TO certification_demo_login;
        GRANT USAGE ON SCHEMA admin_auth TO certification_demo_login;
        GRANT SELECT, INSERT, UPDATE, DELETE ON admin_auth.shared_admin_session TO certification_demo_login;
        GRANT SELECT ON admin_auth.admin_profile TO certification_demo_login;
        GRANT SELECT ON zg.account, zg.certification, zg.admin_certification_audit,
            zg.certification_course_evidence TO certification_demo_reader;
        GRANT SELECT ON zg.certification TO certification_demo_writer;
        GRANT SELECT (admin_account_id, name, role) ON zg.admin_account TO certification_demo_writer;
        GRANT SELECT, INSERT ON zg.admin_certification_audit TO certification_demo_writer;
        GRANT UPDATE (status, admin_id, admin_name, admin_at, reject_reason, rejected_by, rejected_at)
            ON zg.certification TO certification_demo_writer;
        UPDATE zg.account SET username = 'cert-demo-student' WHERE account_id = 'student';
        UPDATE zg.certification SET submitted_at = 1796601600000, minister_at = 1796688000000
            WHERE certification_id = 'camp/return';
        INSERT INTO zg.certification (certification_id, student_id, level, status, submitted_at,
            minister_id, minister_name, minister_at)
        VALUES ('cert/approve', 'student', '初阶', 'minister_approved', 1796774400000, 'department', '初审人', 1796860800000),
            ('cert/reject', 'student', '中阶', 'minister_approved', 1796688000000, 'department', '初审人', 1796774400000),
            ('cert/no-evidence', 'student', '初阶', 'submitted', 1796515200000, NULL, NULL, NULL);
        INSERT INTO zg.certification_course_evidence VALUES
            ('cert/approve', 2, 'STM32 绘制与焊接', '已完成', '合格', '报告审核员乙', NULL, '满足要求'),
            ('cert/approve', 1, 'C 语言', '已完成', '优秀', '报告审核员甲', '助教甲', '满足要求'),
            ('cert/reject', 1, 'QT 上位机', '进行中', '不合格', '报告审核员乙', '助教乙', '待补充'),
            ('camp/return', 1, '51 单片机学习', '已完成', NULL, NULL, '助教甲', NULL);
    """)
    db.execute("UPDATE zg.admin_account SET account = %s, password_hash = %s WHERE admin_account_id = 'shared/admin'",
               (LOGIN['account'], password_hasher.hash(LOGIN['password'])))
    query = urlencode({'host': db.info.host, 'port': db.info.port})
    os.environ['CERTIFICATION_WRITE_ENABLED'] = 'true'
    os.environ['CERTIFICATION_DATABASE_URL'] = f'postgresql://certification_demo_writer@/postgres?{query}'
    app = FastAPI(title='认证隔离验收样例')
    app.state.settings = Settings(
        _env_file=None,
        auth_mode='shared',
        auth_origins=origin,
        jwt_secret=uuid4().hex + uuid4().hex,
        database_url=f'postgresql://certification_demo_login@/postgres?{query}',
        shared_auth_database_url=f'postgresql://certification_demo_login@/postgres?{query}',
        learning_database_url=f'postgresql://certification_demo_reader@/postgres?{query}',
    )
    app.add_middleware(CORSMiddleware, allow_origins=[origin], allow_credentials=True,
                       allow_methods=['GET', 'POST'], allow_headers=['Content-Type'])
    app.include_router(auth_router)
    app.include_router(command_router)
    app.include_router(read_router)
    return app


def verifyFixture(db):
    """验证无会话和来源限制、证据隔离、真实终审写入和回读。"""
    app = buildFixture(db, ORIGIN)
    origin = ORIGIN.encode()
    applications = PREFIX + '/applications/'
    request(app, 'GET', applications + 'cert/approve', 401)
    request(app, 'POST', RETURN, 401, body=RETURN_BODY, origin=origin)
    _, headers = request(app, 'POST', '/api/auth/login', 200, body=LOGIN, origin=origin)
    cookie = headers[b'set-cookie'].split(b';', 1)[0]
    me, _ = request(app, 'GET', '/api/auth/me', 200, cookie=cookie)
    assert me['role'] == 'admin' and me['id'] == 'shared/admin'
    request(app, 'POST', RETURN, 403, body=RETURN_BODY, cookie=cookie, origin=b'https://untrusted.example')
    approve, _ = request(app, 'GET', applications + 'cert/approve', 200, cookie=cookie)
    evidence = approve['course_evidence']
    assert evidence == [
        {'course_name': 'C 语言', 'learning_status': '已完成', 'report_result': '优秀',
         'report_reviewer': '报告审核员甲', 'teaching_assistant': '助教甲', 'qualification': '满足要求'},
        {'course_name': 'STM32 绘制与焊接', 'learning_status': '已完成', 'report_result': '合格',
         'report_reviewer': '报告审核员乙', 'teaching_assistant': None, 'qualification': '满足要求'},
    ]
    missing, _ = request(app, 'GET', applications + 'cert/no-evidence', 200, cookie=cookie)
    assert missing['account_id'] == approve['account_id'] and missing['course_evidence'] is None
    db.execute('REVOKE SELECT ON zg.certification_course_evidence FROM certification_demo_reader')
    limited, _ = request(app, 'GET', applications + 'cert/approve', 200, cookie=cookie)
    assert limited['course_evidence'] is None
    db.execute('GRANT SELECT ON zg.certification_course_evidence TO certification_demo_reader')
    batch = {'items': [
        {'application_id': 'cert/approve', 'stage': 'admin_review', 'expected_status': 'minister_approved',
         'decision': 'approve'},
        {'application_id': 'cert/reject', 'stage': 'admin_review', 'expected_status': 'minister_approved',
         'decision': 'reject', 'reason': '报告不合格'},
    ]}
    reviewed, _ = request(app, 'POST', PREFIX + '/reviews', 200, body=batch, cookie=cookie, origin=origin)
    assert [item['status'] for item in reviewed['items']] == ['processing', 'rejected']
    returned, _ = request(app, 'POST', RETURN, 200, body=RETURN_BODY, cookie=cookie, origin=origin)
    for row in [*reviewed['items'], returned]:
        detail, _ = request(app, 'GET', applications + row['application_id'], 200, cookie=cookie)
        assert detail['status'] == row['status']
        assert detail['final_review_audit']['action'] == row['action']
    approveAfter, _ = request(app, 'GET', applications + 'cert/approve', 200, cookie=cookie)
    assert approveAfter['course_evidence'] == evidence
    request(app, 'POST', '/api/auth/logout', 204, cookie=cookie, origin=origin)
    request(app, 'GET', applications + 'cert/approve', 401, cookie=cookie)
    print('认证隔离 fixture 检查通过')


def main():
    """默认运行回归，使用 --serve 开启本机验收 API。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--serve', action='store_true')
    parser.add_argument('--port', type=int, default=PORT)
    parser.add_argument('--origin', default=ORIGIN)
    args = parser.parse_args()
    if args.serve:
        run_isolated(lambda db: uvicorn.run(buildFixture(db, args.origin), host='127.0.0.1', port=args.port))
    else:
        run_isolated(verifyFixture)


if __name__ == '__main__':
    main()
