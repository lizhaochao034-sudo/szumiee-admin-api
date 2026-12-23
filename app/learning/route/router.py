"""共享路线的目录、详情与草稿入口。"""

from fastapi import APIRouter, HTTPException, Request
from pydantic_settings import SettingsError
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from app.auth.schemas import Identity
from app.auth.http import AuthRoute
from app.learning import PREFIX
from app.auth.dependencies import Admin, check_origin
from app.learning.dependencies import initializeRouteCourseWrite, learning_connection, learning_engine
from app.learning.course.storage import CreatorMissing
from app.learning.route.storage import InvalidRouteCourses, RouteConflict, RouteMissing, RouteVersionStorageMissing, write_route_draft
from app.learning.common import Limit, Offset, Page, page
from app.learning.permissions import creatorSettings
from app.learning.route.repository import ROUTES, read_route, read_route_release
from app.learning.route.schemas import Route, RouteDetail, RouteDraft, RouteDraftUpdate, RouteRelease


router = APIRouter(prefix=PREFIX, tags=["learning"], route_class=AuthRoute)


@router.get("/routes")
def list_routes(request: Request, admin: Admin, offset: Offset = 0, limit: Limit = 30) -> Page[Route]:
    """按路线编号分页，并保留路线期次。

    \f
    GET /api/auth/learning/routes。

    读取供管理端目录展示的共享路线。

    Args:
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。
        offset: 跳过的目录记录数。
        limit: 本页最多返回的记录数。

    Returns:
        按路线编号排列的摘要及下一页偏移量。

    Raises:
        HTTPException: 角色未授权时返回 403，共享库不可用时返回 503。
    """
    with learning_connection(request, admin) as connection:
        return page(connection, ROUTES + " ORDER BY r.route_id", Route, offset, limit)


def save_route_draft(request: Request, admin: Identity, body: RouteDraft, route_id: str | None = None) -> RouteDetail:
    """检查草稿写权限，保存后在同一事务内回读。

    Args:
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。
        body: 草稿内容，更新时还包含客户端上次读取的修改时间。
        route_id: 更新目标编号，为 None 时创建新路线。

    Returns:
        保存后的路线详情。

    Raises:
        HTTPException: 来源或权限不符时返回 403，更新目标不存在时返回 404，版本或约束冲突时返回 409，课程组合不合法时返回 422，配置、迁移或数据库不可用时返回 503。
    """
    check_origin(request)
    if not admin.business_admin:
        raise HTTPException(status_code=403, detail="无权保存共享路线")
    url = request.app.state.settings.learning_write_url("route")
    try:
        config = creatorSettings(request)
        if not request.app.state.settings.learning_route_write_enabled:
            raise HTTPException(status_code=403, detail="共享路线草稿写入未启用")
        if url is None or not config.learning_course_creator_map:
            raise HTTPException(status_code=503, detail="共享路线写入尚未配置")
        creator = config.learning_creator(admin.id)
        if not creator:
            raise HTTPException(status_code=403, detail="当前管理员没有共享学习数据创建人映射")
        with learning_engine(url.get_secret_value()).begin() as connection:
            initializeRouteCourseWrite(connection)
            if not connection.scalar(text("SELECT to_regclass('zg.route_stage') IS NOT NULL")):
                raise HTTPException(status_code=503, detail="共享路线阶段尚未迁移")
            # 未提供任何阶段编号时使用旧的按等级匹配方式，显式提供时保留客户端的编号信息。
            saved_id = write_route_draft(
                connection, creator=creator, name=body.name, description=body.description, period=body.period,
                stages=[(stage.level, [course.course_id for course in stage.courses]) for stage in body.stages],
                stage_ids=[stage.stage_id for stage in body.stages]
                if any("stage_id" in stage.model_fields_set for stage in body.stages) else None,
                course_versions={course.course_id: str(course.course_version_id) for stage in body.stages
                                 for course in stage.courses if course.course_version_id is not None},
                route_id=route_id,
                expected_updated_at=body.expected_updated_at if isinstance(body, RouteDraftUpdate) else None,
            )
            return read_route(connection, saved_id)
    except CreatorMissing:
        raise HTTPException(status_code=503, detail="共享学习数据创建人映射无效") from None
    except RouteMissing:
        raise HTTPException(status_code=404, detail="路线不存在") from None
    except RouteConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from None
    except RouteVersionStorageMissing:
        raise HTTPException(status_code=503, detail="路线草稿固定版本尚未迁移") from None
    except InvalidRouteCourses as error:
        raise HTTPException(status_code=422, detail=str(error)) from None
    except IntegrityError as error:
        if getattr(error.orig, "sqlstate", None) in {"23503", "23505"}:
            raise HTTPException(status_code=409, detail="路线数据与已有记录冲突") from None
        raise HTTPException(status_code=503, detail="共享路线暂无法保存") from None
    except (SettingsError, ValueError, SQLAlchemyError):
        raise HTTPException(status_code=503, detail="共享路线暂无法保存") from None


@router.post("/routes", status_code=201)
def create_route(body: RouteDraft, request: Request, admin: Admin) -> RouteDetail:
    """创建共享路线草稿。

    \f
    POST /api/auth/learning/routes。

    按给定期次和阶段结构新建草稿。

    Args:
        body: 路线名称、说明、期次和阶段课程。
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。

    Returns:
        新建的路线详情。

    Raises:
        HTTPException: 来源或权限不符时返回 403，更新目标不存在时返回 404，版本或约束冲突时返回 409，课程组合不合法时返回 422，配置、迁移或数据库不可用时返回 503。
    """
    return save_route_draft(request, admin, body)


@router.put("/routes/{route_id:path}/draft")
def update_route_draft(body: RouteDraftUpdate, request: Request, admin: Admin, route_id: str) -> RouteDetail:
    """保存已有共享路线草稿。

    \f
    PUT /api/auth/learning/routes/{route_id}/draft。

    保存草稿结构时校验客户端看到的版本。

    Args:
        body: 新草稿内容和预期修改时间。
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。
        route_id: 路线业务编号。

    Returns:
        保存后回读的路线详情。

    Raises:
        HTTPException: 来源或权限不符时返回 403，更新目标不存在时返回 404，版本或约束冲突时返回 409，课程组合不合法时返回 422，配置、迁移或数据库不可用时返回 503。
    """
    return save_route_draft(request, admin, body, route_id)


# 先匹配 /release，避免被允许斜杠的详情路由截获。
@router.get("/routes/{route_id:path}/release", response_model_exclude_unset=True, responses={
    404: {
        "description": "路线不存在或尚未发布",
        "content": {"application/json": {"schema": {
            "type": "object", "required": ["detail"],
            "properties": {"detail": {"type": "string", "enum": ["路线不存在", "路线尚未发布"]}},
        }}},
    },
})
def get_route_release(request: Request, admin: Admin, route_id: str) -> RouteRelease:
    """读取路线最近一次发布的快照。空描述返回空字符串。"""
    with learning_connection(request, admin) as connection:
        return read_route_release(connection, route_id)


@router.get("/routes/{route_id:path}")
def get_route(request: Request, admin: Admin, route_id: str) -> RouteDetail:
    """按等级顺序读取阶段及各阶段课程。

    \f
    GET /api/auth/learning/routes/{route_id}。

    读取路线期次、各阶段及课程排序。

    Args:
        request: 当前 HTTP 请求。
        admin: 会话中认证的管理员。
        route_id: 路线业务编号，路由允许其中含斜杠。

    Returns:
        当前路线的详情快照。

    Raises:
        HTTPException: 角色未授权时返回 403，共享库不可用时返回 503。
        HTTPException: 指定路线不存在时返回 404。
    """
    with learning_connection(request, admin) as connection:
        return read_route(connection, route_id)
