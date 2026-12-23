"""提供已认证的座位管理路由。"""

from contextlib import contextmanager
from typing import Annotated

from fastapi import APIRouter, Depends, Form, HTTPException, Path, Query, Request, Response, UploadFile
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, SQLAlchemyError

from app.auth.dependencies import Admin, check_origin
from app.auth.http import AuthRoute
from app.core.config import SeatingSettings
from app.core.database import ROLES
from app.learning.dependencies import learning_connection, learning_engine
from app.seating import repository as repo, schemas as s, workbook

router = APIRouter(prefix="/api/auth/seating", tags=["seating"], route_class=AuthRoute,
                   responses={401: {"description": "请先登录"}, 403: {"description": "无权操作"},
                              503: {"description": "座位数据或认证暂不可用"}})
YearQuery = Annotated[int, Query(ge=1000, le=9999)]
YearPath = Annotated[int, Path(ge=1000, le=9999)]
origin = [Depends(check_origin)]
missing = {404: {"description": "教室、座位或年度成员不存在"}}
write_errors = {**missing, 409: {"description": "预期状态过期或资源冲突"}}


def require_role(admin):
    """保证非数据库接口也应用管理员角色校验。

    Args:
        admin: 已认证的管理员身份。
    """
    if admin.role not in ROLES:
        raise HTTPException(403, "无权管理座位")


def writer_url(request: Request, admin):
    """校验写权限并获取独立的席位写库配置。

    Args:
        request: 提供应用启动时的配置。
        admin: 已认证的管理员身份。

    Returns:
        独立写连接地址。
    """
    if not admin.business_admin:
        raise HTTPException(403, "无权写入座位管理数据")
    settings = request.app.state.settings
    config = settings if settings.production_strict else SeatingSettings(_env_file=None)
    url = config.seating_write_database_url
    if not config.seating_write_enabled or not url or not url.get_secret_value().strip():
        raise HTTPException(503, "座位写入尚未启用")
    return url.get_secret_value()


@contextmanager
def write_seating(request: Request, admin):
    """在单个事务中串行化排座、改布局和确认导入。

    Args:
        request: 提供座位写入配置的请求。
        admin: 发起写操作的管理员身份。

    Yields:
        包含事务级写锁的数据库连接。
    """
    url = writer_url(request, admin)
    try:
        with learning_engine(url).begin() as db:
            db.execute(text("SET TRANSACTION ISOLATION LEVEL READ COMMITTED"))
            db.execute(text("SET LOCAL statement_timeout = '5s'"))
            db.execute(text("SELECT pg_advisory_xact_lock(1463950017, 1)"))
            yield db
    except DBAPIError as error:
        if getattr(error.orig, "sqlstate", None) in {"23503", "23505", "23514", "40001", "40P01"}:
            raise HTTPException(409, "座位数据已变化，请刷新后重试") from None
        raise HTTPException(503, "座位数据暂不可用") from None
    except (ValueError, SQLAlchemyError):
        raise HTTPException(503, "座位数据暂不可用") from None


@router.get("/classrooms", summary="查询教室列表")
def list_classrooms(request: Request, admin: Admin) -> s.Classrooms:
    """查询已有教室及是否已配置布局。

    Args:
        request: 提供共享读取配置的请求。
        admin: 已认证的管理员。

    Returns:
        教室及布局状态列表。
    """
    with learning_connection(request, admin) as db:
        return repo.classrooms(db)


@router.get("/classrooms/{classroom_id}/layout", summary="读取教室座位图", responses=missing)
def get_layout(request: Request, admin: Admin, classroom_id: s.Id, camp_year: YearQuery) -> s.Layout:
    """按年度查询教室当前布局和座位占用。

    Args:
        request: 提供共享读取配置的请求。
        admin: 已认证的管理员。
        classroom_id: 教室标识。
        camp_year: 查询占用状态的年度。

    Returns:
        当前布局和指定年度的占用。
    """
    with learning_connection(request, admin) as db:
        return repo.layout(db, classroom_id, camp_year)


@router.get("/camps", summary="查询参营年度")
def list_camps(request: Request, admin: Admin) -> s.CampYears:
    """读取有参营成员的年度。"""
    with learning_connection(request, admin) as db:
        return repo.camp_years(db)


@router.get("/members/{account_id:path}/camps", summary="查询成员参营年度", responses=missing)
def list_member_camps(request: Request, admin: Admin, account_id: s.Id) -> s.CampYears:
    """读取指定成员参加的年度。"""
    with learning_connection(request, admin) as db:
        return repo.camp_years(db, account_id)


@router.get("/camps/{camp_year}/schools", summary="查询参营成员院校")
def list_camp_schools(request: Request, admin: Admin, camp_year: YearPath) -> s.CampSchools:
    """读取指定年度可用于筛选的院校。"""
    with learning_connection(request, admin) as db:
        from app.seating.school_cache import schools
        return schools(db, admin, camp_year)


@router.get("/camps/{camp_year}/members", summary="查询参营候选成员")
def list_candidates(request: Request, admin: Admin, camp_year: YearPath,
                    q: Annotated[str, Query(max_length=128)] = "",
                    school: Annotated[str | None, Query(max_length=128)] = None,
                    offset: Annotated[int, Query(ge=0, le=1_000_000)] = 0,
                    limit: Annotated[int, Query(ge=1, le=100)] = 20,
                    school_missing: bool = False) -> s.Candidates:
    """按学校和搜索词分页查询参营候选名单。

    Args:
        request: 提供共享读取配置的请求。
        admin: 已认证的管理员。
        camp_year: 参营年度。
        q: 姓名或用户名搜索词。
        school: 精确筛选的学校。
        offset: 起始偏移。
        limit: 每页最大条数。

    Returns:
        筛选后的候选分页。
    """
    if "\x00" in q or (school is not None and "\x00" in school):
        raise HTTPException(422, "筛选文本无效")
    if school_missing and school is not None:
        raise HTTPException(422, "学校与未填写学校不能同时筛选")
    with learning_connection(request, admin) as db:
        return repo.candidates(db, camp_year, q.strip(), school, offset, limit, school_missing=school_missing)


@router.get("/camps/{camp_year}/members/{account_id:path}/seat", summary="读取成员座位", responses=missing)
def get_member_seat(request: Request, admin: Admin, camp_year: YearPath, account_id: s.Id) -> s.SeatResult:
    """回读成员在选择年度的座位。

    Args:
        request: 提供共享读取配置的请求。
        admin: 已认证的管理员。
        camp_year: 参营年度。
        account_id: 成员账号。

    Returns:
        成员座位，未分配时座位为空。
    """
    with learning_connection(request, admin) as db:
        return repo.member_seat(db, camp_year, account_id)


@router.put("/camps/{camp_year}/members/{account_id:path}/seat", summary="分配或换座",
            dependencies=origin, responses=write_errors)
def put_member_seat(request: Request, admin: Admin, camp_year: YearPath, account_id: s.Id, body: s.Assign) -> s.Changes:
    """按两个预期状态检查后进行分配、移座或换座。

    Args:
        admin: 写操作管理员。
        camp_year: 参营年度。
        account_id: 发起分配的成员账号。
        body: 目标座位及双方预期状态。

    Returns:
        本次操作影响的成员和座位。
    """
    with write_seating(request, admin) as db:
        return repo.assign(db, camp_year, account_id, body, admin.id)


@router.delete("/camps/{camp_year}/members/{account_id:path}/seat", summary="清空成员座位",
               dependencies=origin, responses=write_errors, status_code=204)
def delete_member_seat(
    request: Request,
    admin: Admin,
    camp_year: YearPath,
    account_id: s.Id,
    expected_seat_id: s.Id,
) -> Response:
    """按预期座位清空分配。

    Args:
        admin: 写操作管理员。
        camp_year: 参营年度。
        account_id: 要清空分配的成员账号。
        expected_seat_id: 管理员读到的当前座位。

    Returns:
        无正文的 204 响应。
    """
    with write_seating(request, admin) as db:
        repo.clear(db, camp_year, account_id, expected_seat_id)
    return Response(status_code=204)


@router.patch("/classrooms/{classroom_id}/layout", summary="编辑教室布局",
              dependencies=origin, responses=write_errors)
def patch_layout(request: Request, admin: Admin, classroom_id: s.Id, body: s.EditLayout) -> s.EditedLayout:
    """按预期版本维护教室布局。

    Args:
        admin: 写操作管理员。
        classroom_id: 要编辑的教室标识。
        body: 布局预期版本和变更集合。

    Returns:
        提交后的布局和版本。
    """
    with write_seating(request, admin) as db:
        return repo.edit(db, classroom_id, body)


@router.get("/layout-imports/template", summary="下载布局模板", response_class=Response,
            responses={200: {"content": {workbook.MEDIA: {"schema": {"type": "string", "format": "binary"}}},
                             "headers": {"Content-Disposition": {"schema": {"type": "string"}}}}})
def download_template(admin: Admin) -> Response:
    """返回标准 XLSX 布局模板。

    Args:
        admin: 已认证的管理员。

    Returns:
        带下载文件名的 XLSX 响应。
    """
    require_role(admin)
    return Response(workbook.template(), media_type=workbook.MEDIA,
                    headers={"Content-Disposition": 'attachment; filename="seating-layout-template.xlsx"'})


def _read_upload(file):
    """检查文件类型和压缩前大小。"""
    if not (file.filename or "").lower().endswith(".xlsx"):
        raise HTTPException(415, "仅支持 XLSX 工作簿")
    payload = file.file.read(workbook.MAX_UPLOAD + 1)
    if len(payload) > workbook.MAX_UPLOAD:
        raise HTTPException(413, "上传文件超出 2 MiB")
    return payload


@router.post("/layout-imports/sheets", summary="读取可导入工作表", dependencies=origin,
             responses={413: {"description": "上传内容超限"}, 415: {"description": "文件类型不支持"}})
def list_import_sheets(admin: Admin, file: UploadFile) -> s.WorkbookSheets:
    """只读枚举工作簿内工作表，不创建预览记录。"""
    if not admin.business_admin:
        raise HTTPException(403, "无权导入座位图")
    return s.WorkbookSheets(sheets=workbook.sheet_names(_read_upload(file)))


@router.post("/layout-imports/preview", summary="预览布局导入", dependencies=origin,
             responses={**write_errors, 413: {"description": "上传内容超限"}, 415: {"description": "文件类型不支持"}})
def preview_import(
    request: Request,
    admin: Admin,
    file: UploadFile,
    sheet_name: Annotated[str, Form(min_length=1, max_length=31)],
    target_classroom_id: Annotated[str | None, Form(min_length=1, max_length=256)] = None,
    new_classroom_name: Annotated[str | None, Form(min_length=1, max_length=40)] = None,
) -> s.Preview:
    """解析单个工作表并为有效结果创建短期预览。

    Args:
        admin: 导入管理员。
        file: 上传的工作簿。
        sheet_name: 要解析的工作表名称。
        target_classroom_id: 待补录教室标识。
        new_classroom_name: 待创建教室名称。

    Returns:
        解析结果和有效预览标识。
    """
    writer_url(request, admin)
    if new_classroom_name is not None:
        new_classroom_name = new_classroom_name.strip()
    if (target_classroom_id is None) == (new_classroom_name is None) or new_classroom_name == "":
        raise HTTPException(422, "请选择已有教室或指定新教室名称")
    if any("\x00" in value for value in (target_classroom_id or "", new_classroom_name or "")):
        raise HTTPException(422, "教室参数无效")
    cells, errors = workbook.parse(_read_upload(file), sheet_name)
    preview_id = None
    if not errors:
        with write_seating(request, admin) as db:
            preview_id = repo.save_preview(db, admin.id, target_classroom_id, new_classroom_name, cells)
    return s.Preview(cells=cells, errors=errors, preview_id=preview_id,
                     seat_count=sum(cell.is_active is True for cell in cells))


@router.post("/layout-imports/confirm", summary="确认布局导入", dependencies=origin,
             responses=write_errors, status_code=201)
def confirm_import(request: Request, admin: Admin, body: s.Confirm) -> s.ImportedLayout:
    """确认属于操作者且尚未过期的预览。

    Args:
        admin: 预览的创建者。
        body: 含预览标识的请求。

    Returns:
        教室标识和已保存的启用座位数。
    """
    with write_seating(request, admin) as db:
        return repo.confirm(db, admin.id, body.preview_id)
