"""从受管目录读取已签发证书并打包为同步 ZIP。"""

import re
from io import BytesIO
from pathlib import Path
from typing import Self
from zipfile import ZIP_STORED, ZipFile

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import text

from app.auth.dependencies import Admin, check_origin
from app.auth.http import AuthRoute
from app.certification.issuer_artifacts import MAX_PDF_BYTES, certificate_directory, open_directory, read_signed_pdf
from app.learning.dependencies import learning_connection
from app.notifications.shared import SafeID

MAX_BATCH_BYTES = 25 * 1024 * 1024
_OBJECT = re.compile(r"certificate-pdf:([A-Za-z0-9][A-Za-z0-9_-]{0,127}\.pdf)")


class ExportRequest(BaseModel):
    """一批不同的已签发证书 ID。"""

    model_config = ConfigDict(extra="forbid")
    certificate_ids: list[SafeID] = Field(min_length=1, max_length=20)

    @model_validator(mode="after")
    def reject_duplicates(self) -> Self:
        """拒绝重复证书 ID，确保每个归档项都对应一条记录。"""
        if len(set(self.certificate_ids)) != len(self.certificate_ids):
            raise ValueError("证书 ID 不得重复")
        return self


def pack_certificates(directory: Path, references: list[str]) -> bytes:
    """按输入顺序归档已签发文件，完整构建后才返回。

    Args:
        directory: 部署配置指定的绝对目录。
        references: 从正式证书目录读取的内部文件引用。

    Returns:
        完整 ZIP 字节。

    Raises:
        HTTPException: 旧引用不受支持或归档中任一文件不可用。
    """
    names = []
    for reference in references:
        match = _OBJECT.fullmatch(reference)
        if match is None:
            raise HTTPException(409, "证书引用暂不支持导出")
        names.append(match[1])
    output = BytesIO()
    remaining = MAX_BATCH_BYTES
    with open_directory(directory) as directory_fd:
        with ZipFile(output, "w", compression=ZIP_STORED) as archive:
            for index, filename in enumerate(names, start=1):
                pdf = read_signed_pdf(directory_fd, filename, min(MAX_PDF_BYTES, remaining))
                archive.writestr(f"certificate-{index:02}.pdf", pdf)
                remaining -= len(pdf)
    return output.getvalue()


router = APIRouter(prefix="/api/auth/certification", tags=["certification"], route_class=AuthRoute)


@router.post(
    "/certificate-exports", summary="同步下载已签发证书 ZIP", response_class=Response,
    responses={
        200: {"content": {"application/zip": {"schema": {"type": "string", "format": "binary"}}},
              "headers": {"Content-Disposition": {"schema": {"type": "string"}}}},
        404: {"description": "批次包含未找到或未签发的证书"},
        409: {"description": "证书引用或文件不可导出"},
        413: {"description": "证书文件或批次超出大小限制"},
        503: {"description": "证书目录、文件或查询暂不可用"},
    },
)
def export_certificates(request: Request, admin: Admin, body: ExportRequest) -> Response:
    """校验管理员会话，查证书签发状态并下载 ZIP。

    Args:
        request: 传入的 HTTP 请求及应用配置。
        admin: 已认证的管理员会话。
        body: 按顺序请求的一批证书 ID。

    Returns:
        附件方式下载的 ZIP 文件。
    """
    check_origin(request)
    directory = certificate_directory("证书导出尚未配置")
    request.state.batch_size = len(body.certificate_ids)
    with learning_connection(request, admin) as connection:
        rows = connection.execute(text("""
            SELECT certification_id, cert_url FROM zg.certification
             WHERE certification_id = ANY(CAST(:ids AS text[]))
               AND status = 'passed' AND NULLIF(btrim(cert_url), '') IS NOT NULL
        """), {"ids": body.certificate_ids}).all()
    references = dict(rows)
    if len(references) != len(body.certificate_ids):
        raise HTTPException(404, "批次包含未找到或未签发的证书")
    result = pack_certificates(directory, [references[key] for key in body.certificate_ids])
    return Response(result, media_type="application/zip", headers={
        "Content-Disposition": 'attachment; filename="certificates.zip"',
        "X-Content-Type-Options": "nosniff",
    })
