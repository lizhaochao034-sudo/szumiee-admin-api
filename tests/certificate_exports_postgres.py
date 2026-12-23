"""在临时数据库及受管文件目录验证证书 ZIP 导出。"""

import os
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from fastapi import FastAPI
from postgres_fixture import run_isolated
from shared_course_create import ORIGIN, request

from app.auth.dependencies import current_admin
from app.auth.schemas import Identity
from app.certification.exports import MAX_BATCH_BYTES, MAX_PDF_BYTES, router
from app.core.config import Settings

URL = "/api/auth/certification/certificate-exports"


def verify_batch_limits(owner, app: FastAPI, folder: Path) -> None:
    """通过导出端点验证同步 ZIP 的件数和原文件体积边界。

    Args:
        owner: 隔离 PostgreSQL 的测试连接。
        app: 挂载实际导出路由的应用。
        folder: 用于存放合成测试文件的临时目录。
    """
    ids = [f"batch-{i:02}" for i in range(21)]
    file = folder / "batch.pdf"
    header, footer = b"%PDF-1.7\n", b"\n%%EOF\n"
    per_file, remainder = divmod(MAX_BATCH_BYTES, 20)
    assert remainder == 0 and per_file + 1 <= MAX_PDF_BYTES
    payload = header + b"0" * (per_file - len(header) - len(footer)) + footer
    file.write_bytes(payload)
    for certificate_id in ids:
        owner.execute("INSERT INTO zg.certification VALUES (%s, 'passed', 'certificate-pdf:batch.pdf')",
                      (certificate_id,))
    result, headers = request(app, "POST", URL, 200, body={"certificate_ids": ids[:20]})
    assert headers[b"content-type"] == b"application/zip"
    with ZipFile(BytesIO(result)) as archive:
        assert len(archive.infolist()) == 20
        assert all(archive.read(info) == payload for info in archive.infolist())
    request(app, "POST", URL, 422, body={"certificate_ids": ids})

    # 只增加一件文件的一字节，其余仍引用原样本。
    (folder / "batch-over.pdf").write_bytes(header + b"0" + payload[len(header):])
    owner.execute("UPDATE zg.certification SET cert_url = 'certificate-pdf:batch-over.pdf' "
                  "WHERE certification_id = %s", (ids[-2],))
    error, headers = request(app, "POST", URL, 413, body={"certificate_ids": ids[:20]})
    assert headers[b"content-type"] == b"application/json" and error["detail"]


def scenario(owner):
    """验证单批下载、授权、输入校验及归档整体失败。

    Args:
        owner: 临时数据库初始化连接。
    """
    owner.execute("""
        CREATE SCHEMA zg;
        CREATE TABLE zg.certification (certification_id text PRIMARY KEY, status text, cert_url text);
        INSERT INTO zg.certification VALUES
          ('good/a', 'passed', 'certificate-pdf:a.pdf'), ('b', 'passed', 'certificate-pdf:b.pdf'),
          ('legacy', 'passed', 'https://example.invalid/a.pdf'), ('pending', 'processing', 'certificate-pdf:a.pdf'),
          ('missing', 'passed', 'certificate-pdf:missing.pdf'), ('format', 'passed', 'certificate-pdf:format.pdf'),
          ('oversize', 'passed', 'certificate-pdf:large.pdf'), ('link', 'passed', 'certificate-pdf:link.pdf');
    """)
    app = FastAPI()
    app.state.settings = Settings(_env_file=None, learning_database_url=os.environ["DATABASE_URL"],
                                  auth_origins=ORIGIN.decode())
    app.include_router(router)
    body = {"certificate_ids": ["good/a"]}
    request(app, "POST", URL, 401, body=body)
    app.dependency_overrides[current_admin] = lambda: Identity(id="test", name="测试", role="admin")
    request(app, "POST", URL, 403, body=body, origin=b"http://wrong.test")
    os.environ["CERTIFICATION_PDF_DIRECTORY"] = "relative-directory"
    request(app, "POST", URL, 503, body=body)
    with TemporaryDirectory() as temp:
        folder = Path(temp)
        os.environ["CERTIFICATION_PDF_DIRECTORY"] = temp
        first = b"%PDF-1.4\n% test-a\n%%EOF\n"
        second = b"%PDF-1.7\n% test-b\n%%EOF\n"
        (folder / "a.pdf").write_bytes(first)
        (folder / "b.pdf").write_bytes(second)
        (folder / "format.pdf").write_bytes(b"invalid")
        (folder / "large.pdf").write_bytes(b"x" * (MAX_PDF_BYTES + 1))
        (folder / "link.pdf").symlink_to(folder / "a.pdf")
        for ids, expected in ((["good/a"], [first]), (["b", "good/a"], [second, first])):
            result, headers = request(app, "POST", URL, 200, body={"certificate_ids": ids})
            assert headers[b"content-type"] == b"application/zip"
            assert headers[b"content-disposition"] == b'attachment; filename="certificates.zip"'
            with ZipFile(BytesIO(result)) as archive:
                assert archive.testzip() is None
                assert archive.namelist() == [f"certificate-{i:02}.pdf" for i in range(1, len(ids) + 1)]
                assert [archive.read(name) for name in archive.namelist()] == expected
        for key, status in (("pending", 404), ("legacy", 409), ("missing", 409), ("format", 409),
                            ("oversize", 413), ("link", 503)):
            result, headers = request(app, "POST", URL, status, body={"certificate_ids": ["good/a", key]})
            assert headers[b"content-type"] == b"application/json" and result["detail"]
        request(app, "POST", URL, 422, body={"certificate_ids": ["b", "b"]})
        assert owner.execute("SELECT count(*) FROM zg.certification").fetchone()[0] == 8
        verify_batch_limits(owner, app, folder)


if __name__ == "__main__":
    run_isolated(scenario)
    print("证书 ZIP 导出隔离 PostgreSQL 回归通过")
