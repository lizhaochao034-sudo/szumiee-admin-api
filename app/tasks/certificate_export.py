"""已签发证书的异步打包和受限下载。"""
import hashlib
import os
from pathlib import Path
from stat import S_ISREG
from tempfile import NamedTemporaryFile

from fastapi import HTTPException, Response
from sqlalchemy import text

from app.certification.exports import ExportRequest, pack_certificates, certificate_directory, MAX_BATCH_BYTES
from app.core.config import Settings
from app.core.database import pooled_engine
from app.learning.dependencies import learning_connection
from app.tasks.authorization import authorize
from app.tasks.store import TaskSettings, transaction


def _root():
    root = Path(os.getenv("ADMIN_TASK_ARTIFACT_DIR", ""))
    if (not root.is_absolute() or root.resolve() != root or not root.is_dir()
            or root.stat().st_mode & 0o077 or root.stat().st_uid != os.getuid()
            or root == certificate_directory("证书目录未配置").resolve()):
        raise HTTPException(503, "产物目录不可用")
    return root


def _issued(conn, ids):
    rows = dict(conn.execute(text("""SELECT certification_id,cert_url FROM zg.certification
        WHERE certification_id=ANY(CAST(:ids AS text[])) AND status='passed'
        AND NULLIF(btrim(cert_url),'') IS NOT NULL"""), {"ids":ids}).all())
    if len(rows) != len(ids):
        raise HTTPException(404, "批次包含未签发的证书")
    return [rows[k] for k in ids]


def prepare(request, admin, body):
    """沿用原学习只读连接和导出顺序。"""
    _root()
    with learning_connection(request, admin) as conn:
        refs = _issued(conn, body.certificate_ids)
    return dict(certificate_ids=body.certificate_ids, refs=refs)


def _verify(task, conn):
    ids = ExportRequest(certificate_ids=task["payload"]["certificate_ids"]).certificate_ids
    refs = _issued(conn, ids)
    if refs != task["payload"]["refs"]:
        raise HTTPException(409, "证书引用已更新")
    return refs


def _filename(task):
    return f"{task['id']}-{task['attempts']}.zip"


def perform(db, task, identity):
    """复核后在同一私有目录发布，只登记完整 ZIP。"""
    root = _root()
    url = Settings().learning_database_url
    if not url:
        raise HTTPException(503)
    engine = pooled_engine(url.get_secret_value())
    with engine.connect() as conn:
        refs = _verify(task, conn)
    content = pack_certificates(certificate_directory("证书未配置"), refs)
    name = _filename(task)
    temp = None
    try:
        with NamedTemporaryFile(dir=root, prefix=name+".", delete=False) as f:
            temp = Path(f.name)
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        authorize(task)
        with engine.connect() as conn:
            _verify(task, conn)
        os.replace(temp, root/name)
    except OSError:
        raise HTTPException(503, "产物写入失败") from None
    finally:
        if temp:
            temp.unlink(missing_ok=True)
    db.execute("""INSERT INTO admin_async_task_artifact(task_id,ref,sha,expires)
        VALUES(%s,%s,%s,clock_timestamp()+interval '1 hour')""",
        (task["id"],name,hashlib.sha256(content).hexdigest()))
    return dict(state="success", good=len(refs), receipt={"count":len(refs)})


def download(db, task, request, admin):
    """核对签发状态、产物摘要和有效期。"""
    with learning_connection(request,admin) as conn:
        _verify(task,conn)
    artifact = db.execute("""SELECT ref,sha FROM admin_async_task_artifact
        WHERE task_id=%s AND removed IS NULL AND expires>clock_timestamp() FOR SHARE""",
        (task["id"],)).fetchone()
    if not artifact or artifact["ref"]!=_filename(task):
        raise HTTPException(404, "产物不可用")
    try:
        fd = os.open(_root()/artifact["ref"], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as f:
            if not S_ISREG(os.fstat(fd).st_mode):
                raise HTTPException(404)
            content = f.read(MAX_BATCH_BYTES+65536)
    except OSError:
        raise HTTPException(404, "产物不可用") from None
    if hashlib.sha256(content).hexdigest()!=artifact["sha"]:
        raise HTTPException(409, "产物已变化")
    return Response(content,media_type="application/zip",headers={
        "Content-Disposition":'attachment; filename="certificates.zip"', "X-Content-Type-Options":"nosniff"})


def cleanup():
    """按已登记的过期引用逐一清理，跳过正在使用的产物。"""
    if not TaskSettings().maintenanceEnabled("cleanup"):
        return 0
    count = 0
    with transaction() as db:
        for row in db.execute("""SELECT t.id,t.attempts,a.ref FROM admin_async_task_artifact a
            JOIN admin_async_task t ON t.id=a.task_id WHERE a.expires<=now() AND a.removed IS NULL
            AND t.status='success' LIMIT 100 FOR UPDATE SKIP LOCKED""").fetchall():
            if row["ref"] == _filename(row):
                (_root()/row["ref"]).unlink(missing_ok=True)
                db.execute("UPDATE admin_async_task_artifact SET removed=now() WHERE task_id=%s",(row["id"],))
                count += 1
    return count


def reconcile(task):
    """导出结果与任务同事务落库，失联后不自动发布遗留文件。"""
    return None
