"""生成和解析座位布局 XLSX，仅读取有限的工作簿部件。"""
from io import BytesIO
from posixpath import normpath
import re
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile

from fastapi import HTTPException

from app.seating.schemas import CellDraft, ImportIssue

MEDIA = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
MAX_UPLOAD = 2 * 1024 * 1024
MAX_EXPANDED = 8 * 1024 * 1024
_SHEET = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
_DOC_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
_TYPES = "http://schemas.openxmlformats.org/package/2006/content-types"
_MARKERS = {"座": "seat", "讲台": "podium", "门": "door", "窗": "window",
            "前门": "front_door", "后门": "back_door"}


def template() -> bytes:
    """生成可直接用于预览的最小布局工作簿。"""
    buffer = BytesIO()
    with ZipFile(buffer, "w", ZIP_DEFLATED) as book:
        book.writestr("[Content_Types].xml", f'<Types xmlns="{_TYPES}">'
            f'<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            f'<Override PartName="/xl/workbook.xml" ContentType="{MEDIA}.main+xml"/>'
            f'<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            '</Types>')
        book.writestr("_rels/.rels", f'<Relationships xmlns="{_REL}">'
            f'<Relationship Id="r1" Type="{_DOC_REL}/officeDocument" Target="xl/workbook.xml"/>'
            '</Relationships>')
        book.writestr("xl/workbook.xml", f'<workbook xmlns="{_SHEET}" xmlns:r="{_DOC_REL}">'
                     '<sheets><sheet name="布局" sheetId="1" r:id="r1"/></sheets></workbook>')
        book.writestr("xl/_rels/workbook.xml.rels", f'<Relationships xmlns="{_REL}">'
            f'<Relationship Id="r1" Type="{_DOC_REL}/worksheet" Target="worksheets/sheet1.xml"/>'
            '</Relationships>')
        book.writestr("xl/worksheets/sheet1.xml", f'<worksheet xmlns="{_SHEET}"><sheetData>'
            '<row r="1"><c r="B1" t="inlineStr"><is><t>讲台</t></is></c></row>'
            '<row r="2"><c r="A2" t="inlineStr"><is><t>座</t></is></c>'
            '<c r="C2" t="inlineStr"><is><t>座</t></is></c></row></sheetData></worksheet>')
    return buffer.getvalue()


def _part(book, path):
    """解析受约束的 XML 部件，拒绝文档类型声明。"""
    raw = book.read(path)
    if b"<!DOCTYPE" in raw.upper() or b"\x00" in raw:
        raise ValueError("unsupported XML declaration")
    return ET.fromstring(raw)


def _sheet_path(book, sheet_name):
    """按工作表名解析内部部件路径。"""
    workbook = _part(book, "xl/workbook.xml")
    for sheet in workbook.findall(f"{{{_SHEET}}}sheets/{{{_SHEET}}}sheet"):
        if sheet.get("name") == sheet_name:
            rel_id = sheet.get(f"{{{_DOC_REL}}}id")
            rels = _part(book, "xl/_rels/workbook.xml.rels")
            for rel in rels.findall(f"{{{_REL}}}Relationship"):
                if rel.get("Id") != rel_id:
                    continue
                target = rel.get("Target", "")
                if rel.get("TargetMode") == "External" or rel.get("Type") != f"{_DOC_REL}/worksheet":
                    raise ValueError("unsupported worksheet")
                path = normpath(target.lstrip("/") if target.startswith("/") else "xl/" + target)
                if not path.startswith("xl/worksheets/") or not path.endswith(".xml"):
                    raise ValueError("invalid worksheet path")
                return path
            raise ValueError("missing worksheet relationship")
    return None


def _text(node):
    """拼接普通文本和富文本片段，排除读音标注。"""
    tag = f"{{{_SHEET}}}"
    parts = node.findall(f"{tag}t") + node.findall(f"{tag}r/{tag}t")
    return "".join(part.text or "" for part in parts)


def _cells(sheet, shared):
    """校验所查工作表的布局格并按坐标生成座号。"""
    tag = f"{{{_SHEET}}}"
    entries, errors = {}, []
    for cell in sheet.findall(f"{tag}sheetData/{tag}row/{tag}c"):
        ref = cell.get("r", "")
        kind = cell.get("t")
        value = cell.findtext(f"{tag}v", default="")
        inline = cell.find(f"{tag}is")
        formula = cell.find(f"{tag}f") is not None
        if inline is not None:
            value = _text(inline)
        elif kind == "s":
            if not re.fullmatch(r"[0-9]{1,8}", value) or int(value) >= len(shared):
                raise ValueError("invalid shared string index")
            value = shared[int(value)]
        value = value.strip()
        if not value and not formula and kind != "e":
            continue
        match = re.fullmatch(r"([A-Z]{1,3})([1-9][0-9]{0,6})", ref)
        if not match:
            raise ValueError("invalid cell reference")
        col = 0
        for char in match[1]:
            col = col * 26 + ord(char) - ord("A") + 1
        row = int(match[2])
        coord = (row, col)
        if row > 40 or col > 40:
            return [], [ImportIssue(cell=ref, message="布局范围不得超过 40 × 40")]
        if formula or kind == "e":
            errors.append(ImportIssue(cell=ref, message="布局单元格不能包含公式或错误值"))
        elif value not in _MARKERS:
            errors.append(ImportIssue(cell=ref, message="仅接受座位和布局标记文本"))
        elif coord in entries:
            errors.append(ImportIssue(cell=ref, message="布局格坐标重复"))
        else:
            entries[coord] = _MARKERS[value]
        if len(errors) >= 100:
            break
    cells = []
    number = 0
    for (row, col), kind in sorted(entries.items()):
        is_seat = kind == "seat"
        if is_seat:
            number += 1
        cells.append(CellDraft(row_no=row, col_no=col, cell_type=kind,
                               seat_no=f"{number:02d}" if is_seat else None, is_active=True if is_seat else None))
    if not number and not errors:
        errors.append(ImportIssue(cell=None, message="工作表至少需要一个座位"))
    return cells, errors


def _validate_book(book):
    """识别普通 XLSX 工作簿并限制资源消耗。"""
    parts = book.infolist()
    if len(parts) > 200 or sum(part.file_size for part in parts) > MAX_EXPANDED:
        raise HTTPException(413, "工作簿解压后大小或部件数超限")
    if any(part.flag_bits & 1 for part in parts):
        raise HTTPException(415, "不支持密码保护的工作簿")
    names = book.namelist()
    if len(names) != len(set(names)):
        raise ValueError("duplicate workbook part")
    if "xl/workbook.xml" not in names or "[Content_Types].xml" not in names:
        raise HTTPException(415, "文件不是 XLSX 工作簿")
    if not any(part.get("ContentType") == f"{MEDIA}.main+xml" for part in _part(book, "[Content_Types].xml")):
        raise HTTPException(415, "仅支持普通 XLSX 工作簿")


def sheet_names(payload):
    """枚举有效的普通工作表，不解析单元格或写入数据库。"""
    try:
        with ZipFile(BytesIO(payload)) as book:
            _validate_book(book)
            document = _part(book, "xl/workbook.xml")
            rels = _part(book, "xl/_rels/workbook.xml.rels")
            ids = {rel.get("Id") for rel in rels.findall(f"{{{_REL}}}Relationship")
                   if rel.get("TargetMode") != "External" and rel.get("Type") == f"{_DOC_REL}/worksheet"}
            names = [sheet.get("name", "") for sheet in document.findall(f"{{{_SHEET}}}sheets/{{{_SHEET}}}sheet")
                     if sheet.get(f"{{{_DOC_REL}}}id") in ids]
            if not names or any(not 1 <= len(name) <= 31 for name in names) or len(names) != len(set(names)):
                raise ValueError("invalid worksheet names")
            return names
    except (BadZipFile, ValueError, ET.ParseError, KeyError, RuntimeError, NotImplementedError):
        raise HTTPException(415, "无法读取工作表。请使用未加密的 XLSX 工作簿") from None


def parse(payload, sheet_name):
    """提取一个工作表并返回布局或可操作的预览错误。"""
    try:
        with ZipFile(BytesIO(payload)) as book:
            _validate_book(book)
            path = _sheet_path(book, sheet_name)
            if path is None:
                return [], [ImportIssue(cell=None, message="工作表不存在")]
            shared = []
            if "xl/sharedStrings.xml" in book.namelist():
                shared = [_text(item) for item in _part(book, "xl/sharedStrings.xml").findall(f"{{{_SHEET}}}si")]
            return _cells(_part(book, path), shared)
    except BadZipFile:
        raise HTTPException(415, "无法读取 XLSX 工作簿") from None
    except (ValueError, ET.ParseError, KeyError, RuntimeError, NotImplementedError):
        return [], [ImportIssue(cell=None, message="工作簿内容无效")]
