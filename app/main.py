"""构建管理员 FastAPI 应用，装配共享设置并注册各业务路由。"""

from contextlib import asynccontextmanager
import logging

from fastapi import FastAPI

from app.admin_accounts.appointments import router as admin_appointments_router
from app.admin_accounts.router import router as admin_accounts_router
from app.api.contract import document_auth
from app.tasks.router import router as tasks_router
from app.api.health import router as health_router
from app.auth.password_reset import router as password_reset_router
from app.auth.router import router as auth_router
from app.badges.router import router as badges_router
from app.certification.commands import router as certification_commands_router
from app.certification.exports import router as certificate_exports_router
from app.certification.manual_awards import router as manual_awards_router
from app.certification.router import router as certification_router
from app.core.config import Settings
from app.core.database import dispose_engines
from app.core.diagnostics import RequestDiagnostics
from app.core.readiness import validateStartup
from app.learning.route import distribution
from app.learning.route import workflow as route_workflow
from app.learning.route import router as routes
from app.learning.progress import confirmations as course_confirmations
from app.learning.progress import router as progress
from app.learning.course import router as courses
from app.learning.task import router as tasks
from app.learning.version import router as course_versions
from app.learning.assignment import router as assignments
from app.learning.summary.router import router as course_summary_router
from app.learning.capability_router import router as capability_router
from app.learning.route.match import router as route_match_router
from app.library.folder_router import router as library_folders_router
from app.library.router import route_archives_router
from app.library.router import router as library_files_router
from app.members.account_imports import router as member_account_imports_router
from app.members.router import router as members_router
from app.notifications.router import router as notifications_router
from app.organizations.camp_groups import router as camp_groups_router
from app.organizations.department_mutations import router as department_mutations_router
from app.organizations.router import router as organizations_router
from app.overview.router import router as overview_router
from app.seating.router import router as seating_router
from app.teaching_assistants.appointments import router as assistant_appointments_router
from app.teaching_assistants.revocations import router as assistant_revocations_router
from app.teaching_assistants.router import router as teaching_assistants_router
from app.teaching_assistants.scopes import router as assistant_scopes_router


logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(application: FastAPI):
    """严格部署在接收请求前核对配置，退出时释放进程连接池。"""
    try:
        try:
            validateStartup(application.state.settings)
        except ValueError:
            logger.error("startup result=failed category=configuration")
            raise
        logger.info("startup result=ok")
        yield
    finally:
        try:
            dispose_engines()
        except Exception:
            logger.error("shutdown result=failed category=database")
            raise
        logger.info("shutdown result=ok")


settings = Settings()
app = FastAPI(title=settings.app_title, version="0.1.0", lifespan=lifespan)
app.add_middleware(RequestDiagnostics)
app.include_router(health_router)
app.state.settings = settings
app.include_router(auth_router)
app.include_router(password_reset_router)

# 分发和大作业子路径必须先于带 :path 转换器的学习详情路由注册。
app.include_router(distribution.router)
app.include_router(progress.router)
app.include_router(course_summary_router)
app.include_router(course_confirmations.router)
app.include_router(assignments.router)
app.include_router(capability_router)
app.include_router(course_versions.router)
app.include_router(courses.router)
app.include_router(tasks.router)
app.include_router(route_workflow.router)
app.include_router(route_match_router)
app.include_router(routes.router)
app.include_router(members_router)
app.include_router(member_account_imports_router)
app.include_router(admin_accounts_router)
app.include_router(admin_appointments_router)
app.include_router(notifications_router)
app.include_router(badges_router)
app.include_router(seating_router)
app.include_router(library_folders_router)
app.include_router(library_files_router)
app.include_router(route_archives_router)
app.include_router(teaching_assistants_router)
app.include_router(assistant_revocations_router)
app.include_router(assistant_appointments_router)
app.include_router(assistant_scopes_router)
app.include_router(overview_router)
app.include_router(certification_commands_router)
app.include_router(manual_awards_router)
app.include_router(certification_router)
app.include_router(certificate_exports_router)
app.include_router(organizations_router)
app.include_router(department_mutations_router)
app.include_router(camp_groups_router)
app.include_router(tasks_router)
document_auth(app)
