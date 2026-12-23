"""读取及保存管理员本人资料，不依赖共享认证表写权限。"""

from typing import Annotated
from uuid import UUID

from fastapi import HTTPException, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, SecretStr, StringConstraints, model_validator
from pydantic_settings import SettingsError
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.auth.dependencies import auth_settings, unavailable
from app.auth.schemas import Identity
from app.certification.issuer_artifacts import certificate_directory, open_directory
from app.core.database import ROLES
from app.learning.common import Name, reject_invalid_text
from app.learning.permissions import hasCreatorAccount
from app.library import repository as library

Contact = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256),
                    AfterValidator(reject_invalid_text)]


class ProfilePatch(BaseModel):
    """仅接受姓名、联系方式与头像引用的局部更新。"""

    model_config = ConfigDict(extra="forbid")
    name: Name | None = None
    contact: Contact | None = None
    avatar_file_id: UUID | None = None

    @model_validator(mode="after")
    def check_fields(self):
        """拒绝空补丁及显式空姓名，允许清除联系信息与头像。"""
        if not self.model_fields_set or ("name" in self.model_fields_set and self.name is None):
            raise ValueError("请提供有效的资料变更")
        return self


class Profile(Identity):
    """返回本人资料与当前会话可展示的写入入口，不含连接和身份映射。"""

    contact: str | None = None
    avatar_file_id: UUID | None = None
    write_capabilities: dict[str, bool]


def _hasConnection(url: SecretStr | None) -> bool:
    return bool(url and url.get_secret_value().strip())


def _canOpenCertificates() -> bool:
    # 沿用导出端的目录校验，仅确认可打开，不读取证书内容。
    try:
        with open_directory(certificate_directory("证书导出尚未配置")):
            return True
    except (HTTPException, OSError, SettingsError, ValueError):
        return False


def writeCapabilities(request: Request, admin: Identity) -> dict[str, bool]:
    """按已加载的设置和登录身份收窄前端入口，实际写入仍由各业务接口独立校验。"""
    settings = request.app.state.settings
    is_super = admin.role == "super_admin"
    is_admin = admin.role in ROLES
    is_shared = settings.auth_mode == "shared"
    operator = admin.id if is_shared else settings.admin_engagement_operator_map.get(admin.id)
    teacher = settings.learning_course_confirmation_teacher_map.get(settings.auth_mode, {}).get(admin.id)
    certification_url = settings.certification_write_database_url
    if certification_url is None and not settings.production_strict:
        certification_url = settings.certification_database_url

    def enabled(flag: bool, url: SecretStr | None) -> bool:
        return is_admin and flag and _hasConnection(url)

    can_reset = is_shared and enabled(settings.password_reset_enabled, settings.password_reset_database_url)
    can_upload = enabled(settings.admin_library_write_enabled, settings.admin_library_write_database_url)
    has_operator = bool(operator and operator.strip())
    return {
        "business_admin": admin.business_admin,
        "member_write": admin.business_admin and enabled(
            settings.admin_member_write_enabled,
            settings.admin_member_write_database_url,
        ),
        "member_account_import": admin.business_admin and is_shared and enabled(
            settings.admin_member_account_import_enabled,
            settings.admin_member_account_import_database_url,
        ),
        "admin_appointment": is_super and not is_shared and enabled(
            settings.admin_appointment_write_enabled,
            settings.admin_appointment_write_database_url,
        ),
        "password_reset_member": can_reset,
        "admin_password_change_self": admin.business_admin and is_shared and enabled(
            settings.admin_password_reset_enabled, settings.admin_password_reset_database_url,
        ),
        "password_reset_admin": is_super and is_shared and enabled(
            settings.admin_password_reset_enabled, settings.admin_password_reset_database_url,
        ),
        "admin_account_create": admin.business_admin and is_shared and enabled(
            settings.admin_account_create_enabled, settings.admin_account_create_database_url,
        ),
        "admin_account_status": admin.business_admin and is_shared and enabled(
            settings.admin_account_status_enabled, settings.admin_account_status_database_url,
        ),
        "admin_role_change": is_super and is_shared and enabled(
            settings.admin_role_change_enabled, settings.admin_role_change_database_url,
        ),
        "seating_write": admin.business_admin and enabled(settings.seating_write_enabled, settings.seating_write_database_url),
        "library_file_write": can_upload,
        "library_folder_write": admin.business_admin and can_upload,
        "notification_write": has_operator and enabled(
            settings.admin_notification_write_enabled,
            settings.admin_notification_write_database_url,
        ),
        "badge_write": has_operator and enabled(
            settings.admin_badge_write_enabled,
            settings.admin_badge_write_database_url,
        ),
        "certification_write": is_shared and enabled(settings.certification_write_enabled, certification_url),
        "certificate_export": is_admin and _hasConnection(settings.learning_database_url) and _canOpenCertificates(),
        "manual_award_write": is_shared and enabled(
            settings.certification_manual_award_write_enabled,
            settings.certification_manual_award_database_url,
        ),
        "course_confirmation_write": bool(teacher and teacher.strip()) and enabled(
            settings.learning_course_confirmation_write_enabled,
            settings.learning_course_confirmation_write_database_url,
        ),
        "assignment_write": settings.learning_assignment_write_enabled and hasCreatorAccount(
            request,
            admin,
            "assignment",
        ),
    }


def profile(request: Request, admin: Identity, patch: ProfilePatch | None = None) -> Profile:
    """在本端认证库读取或原子更新经过认证的本人资料。

    Args:
        request: 提供认证和资料库配置的请求。
        admin: 已校验会话的账户身份。
        patch: 局部更新，None 表示只读。

    Returns:
        含本人基本资料的身份响应。

    Raises:
        HTTPException: 无效头像或个人资料库不可用。
    """
    settings, engine, _ = auth_settings(request)
    capabilities = writeCapabilities(request, admin)
    values = patch.model_dump(exclude_unset=True) if patch is not None else {}
    if values.get("avatar_file_id") is not None:
        with library.transaction(request, admin) as connection:
            item = library.detail(connection, request, admin, values["avatar_file_id"])
        if item.purpose != "avatar":
            raise HTTPException(422, "请选择头像用途的图片资料")
    key = {"mode": settings.auth_mode, "id": admin.id}
    try:
        with engine.begin() as connection:
            connection.execute(text("SET LOCAL statement_timeout = '5s'"))
            if patch is None:
                if connection.scalar(text("SELECT to_regclass('admin_auth.admin_profile')")) is None:
                    return Profile(**admin.model_dump(), write_capabilities=capabilities)
                row = connection.execute(text("""
                    SELECT name, contact, avatar_file_id FROM admin_auth.admin_profile
                    WHERE auth_mode = :mode AND account_id = :id
                """), key).mappings().one_or_none()
            else:
                fields = [field for field in ("name", "contact", "avatar_file_id") if field in values]
                columns = ", ".join(fields)
                bindings = ", ".join(f":{field}" for field in fields)
                changes = ", ".join(f"{field} = EXCLUDED.{field}" for field in fields)
                row = connection.execute(text(f"""
                    INSERT INTO admin_auth.admin_profile (auth_mode, account_id, {columns})
                    VALUES (:mode, :id, {bindings})
                    ON CONFLICT (auth_mode, account_id) DO UPDATE SET {changes}
                    RETURNING name, contact, avatar_file_id
                """), key | values).mappings().one()
    except SQLAlchemyError:
        raise unavailable() from None
    data = dict(row) if row is not None else {}
    data["name"] = data.get("name") or admin.name
    return Profile(**(admin.model_dump() | data), write_capabilities=capabilities)
