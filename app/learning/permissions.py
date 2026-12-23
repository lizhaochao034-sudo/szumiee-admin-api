"""管理员学习功能的能力与写入配置。"""

from functools import lru_cache
from typing import Literal

from fastapi import Request
from pydantic import BaseModel, Field, SecretStr
from pydantic_settings import SettingsError

from app.auth.schemas import Identity
from app.core.config import CourseVersionSettings, CourseWriteSettings
from app.learning.course.storage import hasCourseAvailability
from app.learning.dependencies import learning_engine
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError


course_write_settings = lru_cache(maxsize=1)(CourseWriteSettings)


def creatorSettings(request: Request) -> CourseWriteSettings:
    """生产复用启动校验过的映射；开发保留首次使用时加载的缓存。"""
    settings = request.app.state.settings
    return settings if settings.production_strict else course_write_settings()


def courseVersionWriteUrl(request: Request) -> SecretStr | None:
    """返回已经开启的课程版本写入连接配置。"""
    settings = request.app.state.settings
    if not settings.production_strict:
        settings = CourseVersionSettings()
    url = settings.learning_course_version_write_database_url
    if settings.learning_course_version_write_enabled and url and url.get_secret_value().strip():
        return url
    return None


def _hasBaseCourseAccess(request: Request) -> bool:
    settings = request.app.state.settings
    read_url = settings.learning_database_url
    return (
        settings.learning_course_write_enabled is True
        and settings.learning_write_url("course") is not None
        and bool(read_url and read_url.get_secret_value().strip())
    )


def canSaveStandaloneCourse(request: Request, admin: Identity) -> bool:
    """独立课程须能完成基础创建、读取修订号和保存正文三个步骤。"""
    return (
        admin.business_admin
        and _hasBaseCourseAccess(request)
        and courseVersionWriteUrl(request) is not None
    )


def hasCreatorAccount(request: Request, admin: Identity, kind: Literal["route", "assignment"]) -> bool:
    """在对应写库以只读事务确认管理员映射的业务账号存在，查询失败时关闭入口。"""
    settings = request.app.state.settings
    if not admin.business_admin:
        return False
    url = settings.learning_write_url(kind)
    if url is None:
        return False
    try:
        creator = creatorSettings(request).learning_creator(admin.id)
        if not creator:
            return False
        with learning_engine(url.get_secret_value()).begin() as connection:
            connection.execute(text("SET TRANSACTION READ ONLY"))
            connection.execute(text("SET LOCAL statement_timeout = '1s'"))
            return bool(connection.scalar(
                text("SELECT EXISTS (SELECT 1 FROM zg.account WHERE account_id = :creator)"),
                {"creator": creator},
            ))
    except (SettingsError, ValueError, SQLAlchemyError):
        return False


def _availabilityReady(request: Request, admin: Identity) -> bool:
    read_url = request.app.state.settings.learning_database_url
    if not admin.business_admin or read_url is None:
        return False
    try:
        write_url = courseVersionWriteUrl(request)
        if write_url is None:
            return False
        for url, requires_update in ((read_url, False), (write_url, True)):
            with learning_engine(url.get_secret_value()).begin() as connection:
                connection.execute(text("SET LOCAL statement_timeout = '1s'"))
                if not hasCourseAvailability(connection):
                    return False
                for column in ('admin_availability_disabled', 'admin_availability_changed_at'):
                    privileges = ('SELECT', 'UPDATE') if requires_update else ('SELECT',)
                    for privilege in privileges:
                        if not connection.scalar(text("""
                            SELECT has_column_privilege('zg.course', :column, :privilege)
                        """), {"column": column, "privilege": privilege}):
                            return False
    except (SettingsError, ValueError, SQLAlchemyError):
        return False
    return True


class LearningCapabilities(BaseModel):
    can_write_tasks: bool
    can_create_course: bool
    can_write_course_versions: bool
    can_write_routes: bool
    can_manage_course_availability: bool = Field(default=False, exclude_if=lambda value: not value)


def learning_capabilities(
    request: Request,
    admin: Identity,
    *,
    include_availability: bool = False,
) -> LearningCapabilities:
    """综合角色、写入开关与创建人映射计算界面能力。

    Args:
        request: 提供共享库配置和任务写入开关。
        admin: 用来核对有业务权限的管理员身份和创建人映射。
        include_availability: 是否额外核查课程启停所需的数据库列及权限。

    Returns:
        任务写入、独立建课、课程版本、路线写入及按需检查的课程停用能力。
    """
    settings = request.app.state.settings
    has_business_access = admin.business_admin
    try:
        can_version = has_business_access and courseVersionWriteUrl(request) is not None
        can_create = can_version and _hasBaseCourseAccess(request)
    except (SettingsError, ValueError):
        can_version = can_create = False
    return LearningCapabilities(
        can_create_course=can_create,
        can_write_course_versions=can_version,
        can_write_routes=settings.learning_route_write_enabled and hasCreatorAccount(request, admin, "route"),
        can_manage_course_availability=can_version and include_availability and _availabilityReady(request, admin),
        can_write_tasks=has_business_access and settings.learning_write_url("task") is not None,
    )
