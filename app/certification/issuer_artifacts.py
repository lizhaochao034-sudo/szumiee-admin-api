"""校验受管目录中的证书 PDF 和出具方清单。"""

import os
import re
from collections.abc import Iterator
from contextlib import contextmanager
from hashlib import sha256
from pathlib import Path
from stat import S_ISREG
from typing import Annotated
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, StringConstraints, ValidationError

from app.core.config import LocalSettings
from app.notifications.shared import SafeID


MAX_PDF_BYTES = 5 * 1024 * 1024


class ExportSettings(LocalSettings):
    """本地证书源目录，缺省时关闭导出。"""

    certification_pdf_directory: Path | None = None


def certificate_directory(missing: str) -> Path:
    """按原有按需加载方式核对证书目录，保留各入口的异常提示。"""
    directory = ExportSettings().certification_pdf_directory
    if directory is None or not directory.is_absolute():
        raise HTTPException(503, missing)
    return directory


@contextmanager
def open_directory(directory: Path) -> Iterator[int]:
    """为一次打包或清单核对固定目录句柄，并在退出时归还。"""
    try:
        fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    except OSError:
        raise HTTPException(503, "证书目录暂不可用") from None
    try:
        yield fd
    finally:
        os.close(fd)


def _read_file(directory_fd: int, filename: str, limit: int, invalid: str) -> bytes:
    fd = os.open(filename, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory_fd)
    try:
        if not S_ISREG(os.fstat(fd).st_mode):
            raise HTTPException(409, invalid)
        # 由本层持有描述符，即使创建文件流失败也能准确释放一次。
        with os.fdopen(fd, "rb", closefd=False) as stream:
            return stream.read(limit + 1)
    finally:
        os.close(fd)


def read_signed_pdf(directory_fd: int, filename: str, max_bytes: int) -> bytes:
    """从已打开的目录读取不跟随符号链接的普通文件。

    Args:
        directory_fd: 受管目录描述符。
        filename: 已通过受管文件名规则的定位名。
        max_bytes: 同时满足单件和批次限制的剩余字节数。

    Returns:
        保持原样的已签发 PDF 字节。

    Raises:
        HTTPException: 文件不可读、格式异常或超过限额。
    """
    try:
        data = _read_file(directory_fd, filename, max_bytes, "证书文件不可导出")
    except FileNotFoundError:
        raise HTTPException(409, "证书文件不存在") from None
    except OSError:
        raise HTTPException(503, "证书文件读取失败") from None
    if len(data) > max_bytes:
        raise HTTPException(413, "证书文件或批次超出大小限制")
    if not re.match(rb"%PDF-[0-9]\.[0-9][\r\n]", data) or not data.rstrip().endswith(b"%%EOF"):
        raise HTTPException(409, "证书文件格式无效")
    return data


class IssuerManifest(BaseModel):
    """证书出具方提供的同名文件清单，绑定人员、等级与文件内容。"""

    model_config = ConfigDict(extra="forbid")
    account_id: SafeID
    level: str
    application_id: SafeID | None = None
    sha256: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]


def verify_certificate(certificate_id: UUID, *, account_id: str, level: str,
                       application_id: str | None = None) -> str:
    """校验证书文件及出具方清单，并返回可供导出的内部引用。

    Args:
        certificate_id: 受管目录中 PDF 与清单的文件 UUID。
        account_id: 接受证书的学员档案编号。
        level: 证书必须匹配的工程师等级。
        application_id: 普通认证申请编号。独立授级的清单此项为空。

    Returns:
        与同步证书 ZIP 兼容的受管引用。

    Raises:
        HTTPException: 证书未配置、文件缺失、文件不匹配或超过上限。
    """
    directory = certificate_directory("证书目录尚未配置")
    try:
        with open_directory(directory) as directory_fd:
            raw_manifest = _read_file(directory_fd, f"{certificate_id}.json", 4096, "证书清单无效")
            if len(raw_manifest) > 4096:
                raise HTTPException(409, "证书清单无效")
            manifest = IssuerManifest.model_validate_json(raw_manifest)
            if manifest.account_id != account_id or manifest.level != level:
                raise HTTPException(409, "证书清单与授级对象不符")
            if manifest.application_id != application_id:
                raise HTTPException(409, "证书清单与认证申请不符")
            filename = f"{certificate_id}.pdf"
            if sha256(read_signed_pdf(directory_fd, filename, MAX_PDF_BYTES)).hexdigest() != manifest.sha256:
                raise HTTPException(409, "证书文件与出具方清单不符")
            return f"certificate-pdf:{filename}"
    except (FileNotFoundError, ValidationError):
        raise HTTPException(409, "证书清单缺失或无效") from None
    except OSError:
        raise HTTPException(503, "证书清单暂不可用") from None
