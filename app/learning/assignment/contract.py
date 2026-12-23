"""OpenAPI 声明。作业文件仍由现有流式处理器解析和下载。"""

from app.learning.assignment.uploads import MAX_ATTACHMENTS


UPLOAD_ERRORS = {
    413: {"description": "上传请求或单文件超过大小限制"},
    415: {"description": "请求媒体类型或文件格式不受支持"},
}

DOWNLOAD_RESPONSES = {
    200: {
        "description": "附件原始字节",
        "content": {"application/octet-stream": {"schema": {"type": "string", "format": "binary"}}},
        "headers": {
            "Content-Disposition": {"description": "附件文件名使用 UTF-8 编码", "schema": {"type": "string"}},
            "X-Content-Type-Options": {"schema": {"type": "string", "const": "nosniff"}},
        },
    },
}


def multipart_contract(*, creating: bool) -> dict:
    """描述创建或更新表单，包括文本省略语义和重复字段。"""
    description = "作业简介。空字符串和纯空白按空值处理。"
    if not creating:
        description = "省略保留原值，空字符串或纯空白清空，非空文本去掉首尾空白后保存。"
    pdf_description = "作业要求 PDF，单文件最多 10 MiB。"
    if not creating:
        pdf_description += "省略则保留原文件关联。"
    binary = {"type": "string", "format": "binary"}
    properties = {
        "name": {"type": "string", "description": "去除首尾空白后 1–200 字。"},
        "description": {"type": "string", "description": description + "去除首尾空白后最多 10000 字。"},
        "requirement_pdf": {**binary, "description": pdf_description},
        "attachments": {
            "type": "array", "items": binary, "maxItems": MAX_ATTACHMENTS,
            "description": "重复提交同名文件字段，每份最多 10 MiB。",
        },
    }
    if not creating:
        properties.update({
            "revision": {"type": "string", "description": "上次回读的作业版本。"},
            "remove_attachment_ids": {
                "type": "array", "items": {"type": "string", "format": "uuid"},
                "maxItems": MAX_ATTACHMENTS, "uniqueItems": True,
                "description": "重复提交同名字段，每个 ID 须属于当前作业。",
            },
        })
    return {"requestBody": {"required": True, "content": {"multipart/form-data": {"schema": {
        "type": "object", "required": ["name", "requirement_pdf" if creating else "revision"],
        "additionalProperties": False, "properties": properties,
    }}}}}
