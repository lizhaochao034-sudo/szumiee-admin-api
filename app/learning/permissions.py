"""管理员学习功能的能力与写入配置。"""

from functools import lru_cache

from fastapi import Request
from pydantic import BaseModel
from pydantic_settings import SettingsError

from app.auth.schemas import Identity
from app.core.learning_courses import CourseWriteSettings


course_write_settings = lru_cache(maxsize=1)(CourseWriteSettings)


class LearningCapabilities(BaseModel):
    can_write_tasks: bool
    can_create_course: bool
    can_write_routes: bool


def learning_capabilities(request: Request, admin: Identity) -> LearningCapabilities:
    """综合角色、写入开关与创建人映射计算界面能力。

    Args:
        request: 提供共享库配置和任务写入开关。
        admin: 用来核对超级管理员身份和创建人映射。

    Returns:
        任务写入、课程创建和路线写入三个能力标志。
    """
    can_create_course = can_write_routes = False
    if admin.role == "super_admin" and request.app.state.settings.learning_database_url is not None:
        try:
            config = course_write_settings()
            can_create_course = bool(config.learning_course_creator_map.get(admin.id))
            can_write_routes = can_create_course and config.learning_route_write_enabled
        except (SettingsError, ValueError):
            # 配置加载失败时，课程创建和路线写入维持默认关闭。
            pass
    return LearningCapabilities(
        can_create_course=can_create_course, can_write_routes=can_write_routes,
        can_write_tasks=admin.role == "super_admin" and request.app.state.settings.learning_task_write_enabled
        and request.app.state.settings.learning_database_url is not None,
    )
