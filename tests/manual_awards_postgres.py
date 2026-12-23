"""在独占 PostgreSQL 集群测试授级、证书导出及失败回滚。"""

import json
import os
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4
from zipfile import ZipFile

from fastapi import FastAPI
from postgres_fixture import migrate_auth, run_isolated
from shared_course_create import request

from app.auth.router import router as auth_router
from app.certification.exports import router as export_router
from app.certification.manual_awards import router as award_router
from app.certification.router import router as read_router
from app.core.config import Settings
from app.core.security import password_hasher

URL = "/api/auth/certification/manual-awards"
PDF = b"%PDF-1.7\n% isolated fixture\n%%EOF\n"


def fixture(owner):
    """建立复合档案、任期、认证记录和最小权限角色。

    Args:
        owner: 隔离集群初始化连接。
    """
    owner.execute("""
        CREATE SCHEMA zg;
        CREATE SCHEMA admin_auth;
        CREATE ROLE admin_login;
        CREATE ROLE course_writer LOGIN;
        CREATE TYPE zg.personal AS (name text, engineer_level text, school text);
        CREATE TYPE zg.acct_certification_ref AS (certification_id text, level text, granted boolean,
            granted_at timestamptz, approved_by_name text, certificate text);
        CREATE TYPE zg.achievements AS (certifications zg.acct_certification_ref[], badge_ids text[]);
        CREATE TABLE zg.account (account_id text PRIMARY KEY, personal zg.personal, achievements zg.achievements, username text);
        CREATE TABLE zg.account_term (account_id text REFERENCES zg.account, kind text, ended_at timestamptz);
        CREATE TABLE zg.admin_account (admin_account_id text PRIMARY KEY, account text UNIQUE NOT NULL,
            name text NOT NULL, role text NOT NULL, password_hash text NOT NULL);
        CREATE TABLE zg.certification (certification_id text PRIMARY KEY, student_id text REFERENCES zg.account,
            level text NOT NULL, status text NOT NULL, submitted_at bigint, minister_id text, minister_name text, minister_at bigint,
            reject_reason text, rejected_by text, rejected_at bigint,
            admin_id text REFERENCES zg.admin_account, admin_name text, admin_at bigint, cert_url text,
            CHECK (status <> 'passed' OR NULLIF(btrim(cert_url), '') IS NOT NULL));
        INSERT INTO zg.account VALUES ('s1', ROW('学员甲','高阶','甲校'),
            ROW(ARRAY[ROW('old','高阶',true,NULL,'历史人员','old-ref')::zg.acct_certification_ref], ARRAY['badge'])),
            ('s2',ROW('学员乙','初阶','乙校'),ROW(NULL,ARRAY['other-badge'])),
            ('staff',ROW('干事','初阶','甲校'),ROW(NULL,NULL));
        INSERT INTO zg.account_term VALUES ('s1','student',NULL),('s2','student',NULL),('staff','student',now());
        INSERT INTO zg.certification (certification_id, student_id, level, status, submitted_at, minister_id, cert_url)
         VALUES ('ordinary','s1','高阶','minister_approved',42,'minister',NULL),
                ('old','s1','高阶','passed',10,'minister','old-ref');
        GRANT USAGE ON SCHEMA zg TO course_writer;
        GRANT SELECT (account_id,personal,achievements,username), UPDATE (personal,achievements) ON zg.account TO course_writer;
        GRANT SELECT (admin_account_id, name, role) ON zg.admin_account TO course_writer;
        GRANT SELECT (account_id,kind,ended_at) ON zg.account_term TO course_writer;
        GRANT SELECT (certification_id,student_id,level,status,cert_url) ON zg.certification TO course_writer;
        GRANT SELECT (submitted_at, admin_at, admin_id, admin_name, minister_id, minister_name, minister_at,
                      reject_reason, rejected_by, rejected_at) ON zg.certification TO course_writer;
        GRANT INSERT (certification_id,student_id,level,status,admin_id,admin_name,admin_at,cert_url)
            ON zg.certification TO course_writer;
    """)
    migrate_auth()
    owner.execute("INSERT INTO zg.admin_account VALUES ('operator','issuer','管理员','admin',%s)",
                  (password_hasher.hash("test-only-password"),))
    owner.execute((Path(__file__).resolve().parents[1] /
                   "migrations/shared/admin_manual_certification_awards.sql").read_text())
    owner.execute("GRANT SELECT ON zg.admin_manual_certification_award TO course_writer")


def stage(folder, body, *, account=None, digest=None):
    """将正式出具方约定的证书和清单写入临时目录。

    Args:
        folder: 临时受管目录。
        body: 测试请求。
        account: 需要覆盖清单账号的可选值。
        digest: 需要覆盖文件摘要的可选值。
    """
    path = folder / body["certificate_id"]
    path.with_suffix(".pdf").write_bytes(PDF)
    path.with_suffix(".json").write_text(json.dumps({"account_id": account or body["account_id"],
          "level": body["level"], "sha256": digest or sha256(PDF).hexdigest()}), encoding="utf-8")


def scenario(owner):
    """通过共享 Cookie 验证证书检查、并发重试、档案回写及 ZIP。

    Args:
        owner: 隔离集群初始化连接。
    """
    fixture(owner)
    app = FastAPI()
    app.state.settings = Settings(auth_mode="shared")
    for router in (auth_router, award_router, export_router, read_router):
        app.include_router(router)
    body = {"account_id": "s1", "level": "卓越", "evidence": " 经评审通过 ",
            "certificate_id": str(uuid4()), "idempotency_key": str(uuid4())}
    request(app, "POST", URL, 401, body=body)
    _, headers = request(app, "POST", "/api/auth/login", 200,
                         body={"account": "issuer", "password": "test-only-password"})
    cookie = headers[b"set-cookie"].split(b";", 1)[0]
    request(app, "POST", URL, 403, body=body, cookie=cookie, origin=b"https://untrusted.invalid")
    request(app, "POST", URL, 422, body=body | {"level": "初阶"}, cookie=cookie)
    os.environ["CERTIFICATION_MANUAL_AWARD_DATABASE_URL"] = os.environ["LEARNING_DATABASE_URL"]
    os.environ["CERTIFICATION_MANUAL_AWARD_WRITE_ENABLED"] = "false"
    request(app, "POST", URL, 503, body=body, cookie=cookie)
    os.environ["CERTIFICATION_MANUAL_AWARD_WRITE_ENABLED"] = "true"
    request(app, "POST", URL, 404, body=body | {"account_id": "missing"}, cookie=cookie)
    request(app, "POST", URL, 409, body=body | {"account_id": "staff"}, cookie=cookie)
    with TemporaryDirectory() as temp:
        folder = Path(temp)
        os.environ["CERTIFICATION_PDF_DIRECTORY"] = temp
        request(app, "POST", URL, 409, body=body, cookie=cookie)
        stage(folder, body, account="s2")
        request(app, "POST", URL, 409, body=body, cookie=cookie)
        stage(folder, body, digest="0" * 64)
        request(app, "POST", URL, 409, body=body, cookie=cookie)
        stage(folder, body)
        # 末步审计失败时，已尝试写入的证书和人员档案都应回滚。
        request(app, "POST", URL, 503, body=body, cookie=cookie)
        assert owner.execute("SELECT count(*) FROM zg.certification").fetchone() == (2,)
        assert owner.execute("SELECT (personal).engineer_level FROM zg.account WHERE account_id='s1'").fetchone() == (
            "高阶",)
        owner.execute("GRANT INSERT ON zg.admin_manual_certification_award TO course_writer")
        with ThreadPoolExecutor(max_workers=2) as pool:
            a, b = [pool.submit(request, app, "POST", URL, 200, body=body, cookie=cookie) for _ in range(2)]
            receipt, _ = a.result()
            assert receipt == b.result()[0]
        assert receipt["certificate_id"] == body["certificate_id"] and receipt["status"] == "passed"
        assert receipt["operator_id"] == "operator" and receipt["operator_name"] == "管理员"
        request(app, "POST", URL, 409, body=body | {"evidence": "其他依据"}, cookie=cookie)
        request(app, "POST", URL, 409, body=body | {"idempotency_key": str(uuid4())}, cookie=cookie)
        result, _ = request(app, "POST", "/api/auth/certification/certificate-exports", 200,
                            cookie=cookie, body={"certificate_ids": [body["certificate_id"]]})
        prefix = "/api/auth/certification"
        owner.execute("REVOKE SELECT ON zg.admin_manual_certification_award FROM course_writer")
        request(app, "GET", prefix + "/applications", 503, cookie=cookie)
        owner.execute("GRANT SELECT (certificate_id) ON zg.admin_manual_certification_award TO course_writer")
        applications, _ = request(app, "GET", prefix + "/applications", 200, cookie=cookie)
        assert applications["total"] == 2
        assert "ordinary" in {item["application_id"] for item in applications["items"]}
        completed, _ = request(app, "GET", prefix + "/applications", 200, cookie=cookie,
                               query_string=b"stage=completed")
        assert all(item["application_id"] != body["certificate_id"] for item in completed["items"])
        request(app, "GET", prefix + "/applications/" + body["certificate_id"], 404, cookie=cookie)
        certificates, _ = request(app, "GET", prefix + "/certificates", 200, cookie=cookie)
        assert body["certificate_id"] in {item["certificate_id"] for item in certificates["items"]}
        with ZipFile(BytesIO(result)) as archive:
            assert archive.read("certificate-01.pdf") == PDF
    assert owner.execute("SELECT status, submitted_at, minister_id FROM zg.certification "
                         "WHERE certification_id='ordinary'").fetchone() == ("minister_approved", 42, "minister")
    assert owner.execute("""
        SELECT (personal).engineer_level, (achievements).badge_ids,
               ((achievements).certifications[1]).certification_id,
               ((achievements).certifications[2]).certification_id
          FROM zg.account WHERE account_id = 's1'
    """).fetchone() == ("卓越", ["badge"], "old", body["certificate_id"])
    assert owner.execute("SELECT evidence, awarded_at_ms FROM zg.admin_manual_certification_award").fetchall() == [
        ("经评审通过", receipt["awarded_at_ms"])]


if __name__ == "__main__":
    run_isolated(scenario)
    print("人工授级及证书 ZIP 隔离 PostgreSQL 回归通过")
