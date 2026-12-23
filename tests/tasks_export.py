"""真实共享会话与合成证书的 ZIP 对照。"""
import os
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
from unittest.mock import patch

from postgres_fixture import run_isolated
from shared_course_create import request
from tasks_fixture import instance
from tasks_permissions import setup
from app.tasks import certificate_export as export
from app.tasks import workers as w
from app.tasks.authorization import authorize,handle


def scenario(db):
    """模拟签发样本、文件异常、撤销和过期。"""
    with instance() as conn, TemporaryDirectory() as root, TemporaryDirectory() as pdf:
        os.environ.update(ADMIN_TASK_ARTIFACT_DIR=root,CERTIFICATION_PDF_DIRECTORY=pdf,
                          ADMIN_TASK_CLEANUP_ENABLED="true")
        app,login=setup(db)
        cookie,other=login("one"),login("two")
        db.execute("CREATE TABLE zg.certification(certification_id text PRIMARY KEY, status text, cert_url text)")
        ids=[str(i) for i in range(21)]
        for k in ids:
            db.execute("INSERT INTO zg.certification VALUES (%s,'passed',%s)",(k,"certificate-pdf:x"+k+".pdf"))
            (Path(pdf)/("x"+k+".pdf")).write_bytes(b"%PDF-1.4\n%"+k.encode()+b"\n%%EOF\n")
        base="/api/auth/tasks/"
        def add(keys,key,code=202):
            async def submit(scope,receive,send):
                scope["headers"].append((b"idempotency-key",key.encode()))
                await app(scope,receive,send)
            return request(submit,"POST",base+"certificate-export",code,body={"certificate_ids":keys},cookie=cookie)[0].get("task_id")
        def contents(blob):
            with ZipFile(BytesIO(blob)) as archive:
                return [(name,archive.read(name)) for name in archive.namelist()]
        for size in [1,20]:
            keys=ids[:size]
            expected=request(app,"POST","/api/auth/certification/certificate-exports",200,
                             body={"certificate_ids":keys},cookie=cookie)[0]
            tid=add(keys,str(size))
            assert w.dispatch(conn)==1
            w.runWorker(conn,"export",True)
            path=base+tid+"/download"
            request(app,"GET",path,404,cookie=other)
            assert contents(request(app,"GET",path,200,cookie=cookie)[0])==contents(expected)
        for keys,code in [(ids,422),(["0","0"],422),([""],422),(["missing"],404)]:
            add(keys,"invalid",code)
        db.execute("UPDATE zg.certification SET status='revoked' WHERE certification_id='0'")
        request(app,"GET",path,404,cookie=cookie)
        add(["0"],"revoked",404)
        for exception in (OSError(28,"disk"),InterruptedError()):
            key=add(["1"],type(exception).__name__)
            w.dispatch(conn)
            with patch.object(export.os,"replace",side_effect=exception):
                w.process(key,"certificate-export",authorize,handle)
            request(app,"GET",base+key+"/download",409,cookie=cookie)
            assert not list(Path(root).glob(key+"*"))
        keep=Path(root)/"keep"
        keep.touch()
        db.execute("UPDATE admin_tasks.admin_async_task_artifact SET expires=now() WHERE task_id=%s",(tid,))
        db.execute("UPDATE zg.certification SET status='passed'")
        request(app,"GET",path,404,cookie=cookie)
        assert export.cleanup()==1 and keep.exists() and len(list(Path(root).glob("*.zip")))==1
        print("PASS real RQ, sync/async 1+20, 21/duplicate/invalid/missing/revoked, owner, disk/interruption, expiry, cleanup")


if __name__=="__main__":
    run_isolated(scenario)
