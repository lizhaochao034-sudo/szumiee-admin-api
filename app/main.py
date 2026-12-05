"""构建管理员 FastAPI 应用，装配共享设置并注册各业务路由。"""

from fastapi import FastAPI

from app.api.health import router as health_router
from app.auth.router import router as auth_router
from app.core.config import Settings
from app.learning import assignments, courses, distribution, progress, routes, tasks
from app.learning.capability_router import router as capability_router

settings = Settings()
app = FastAPI(title=settings.app_title, version="0.1.0")
app.include_router(health_router)
app.state.settings = settings
app.include_router(auth_router)

# 分发和大作业子路径必须先于带 :path 转换器的学习详情路由注册。
app.include_router(distribution.router)
app.include_router(progress.router)
app.include_router(assignments.router)
app.include_router(capability_router)
app.include_router(courses.router)
app.include_router(tasks.router)
app.include_router(routes.router)
