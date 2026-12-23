"""在调用方的事务中存储作业要求 PDF 和附件。"""

import asyncio
from collections.abc import Callable

from anyio import CancelScope
from sqlalchemy import text
from starlette.concurrency import run_in_threadpool

from app.learning.assignment.uploads import Upload


def pdf_ref(upload: Upload) -> dict:
    """生成作业主记录引用要求 PDF 的列参数。

    Args:
        upload: 已校验的作业要求 PDF。

    Returns:
        保存原文件名和数据库文件标识的 SQL 参数。
    """
    return dict(pdf_name=upload.name, pdf_key=f"db:assignment-file/{upload.file_id}")


def store_file(connection, assignment_id: str, kind: str, upload: Upload) -> None:
    """在调用方的事务内读取并保存一个文件。

    Args:
        connection: 已开启写入事务的连接。
        assignment_id: 所属作业的业务 ID。
        kind: 文件用途，取 requirement 或 attachment。
        upload: 已校验且临时文件仍打开的上传对象。

    Raises:
        OSError: 读取临时文件失败。
        SQLAlchemyError: 插入附件记录失败，由调用方管理事务。
    """
    # bytea 参数需要完整的单文件 payload。本次执行结束后不再引用它。
    payload = upload.file.file.read(upload.size_bytes + 1)
    if len(payload) != upload.size_bytes:
        raise OSError("作业临时文件大小与上传记录不符")
    connection.execute(text("""
        INSERT INTO zg.assignment_file (file_id, assignment_id, kind, original_name, payload)
        VALUES (:file_id, :assignment_id, :kind, :name, :payload)
    """), dict(file_id=upload.file_id, assignment_id=assignment_id, kind=kind, name=upload.name,
               payload=payload))


async def run_file_write[T](write: Callable[..., T], *args) -> T:
    """等待同步事务结束，避免取消请求时提前关闭上传文件。

    Args:
        write: 使用上传文件句柄的同步事务函数。
        *args: 传给事务函数的实参。

    Returns:
        同步事务的返回值。

    Raises:
        asyncio.CancelledError: 请求取消时，等待工作线程结束后继续传播取消。
        Exception: 请求未取消时，传播同步写入抛出的异常。
    """
    worker = asyncio.create_task(run_in_threadpool(write, *args))
    try:
        return await asyncio.shield(worker)
    except asyncio.CancelledError:
        # ASGI 服务器可直接取消 asyncio 任务，运行中的线程仍会继续。
        with CancelScope(shield=True):
            while not worker.done():
                try:
                    await asyncio.wait((worker,))
                except asyncio.CancelledError:
                    continue
        if not worker.cancelled():
            worker.exception()  # 请求已取消，取走后台异常以免产生未处理任务告警。
        raise
