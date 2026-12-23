"""读取本端应用和迁移配置。"""

from typing import Literal

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class LocalSettings(BaseSettings):
    """接受环境变量及本地 .env，忽略属于其他命令的设置。"""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")


class DatabasePoolSettings(LocalSettings):
    """配置 API 数据库连接池，默认并发上限为五个连接。"""

    admin_database_pool_size: int = Field(default=2, ge=1)
    admin_database_pool_max_overflow: int = Field(default=3, ge=0)
    admin_database_pool_timeout: float = Field(default=5, gt=0)


class CourseWriteSettings(LocalSettings):
    """配置路线和大作业使用的业务创建人。"""

    learning_course_creator_map: dict[str, str] = Field(default_factory=dict)

    def learning_creator(self, admin_id: str) -> str | None:
        """排除空白映射，保留业务标识原值。"""
        creator = self.learning_course_creator_map.get(admin_id)
        return creator if creator and creator.strip() else None


class CourseVersionSettings(LocalSettings):
    """课程草稿、发布与停用复用同一写入开关和连接。"""

    learning_course_version_write_enabled: bool = False
    learning_course_version_write_database_url: SecretStr | None = None


class ConfirmationSettings(LocalSettings):
    """配置课程确认专用写连接及按认证模式区分的教师映射。"""

    learning_course_confirmation_write_enabled: bool = False
    learning_course_confirmation_write_database_url: SecretStr | None = None
    learning_course_confirmation_teacher_map: dict[str, dict[str, str]] = Field(default_factory=dict)


class EngagementSettings(LocalSettings):
    """通知和徽章分别使用专用写连接，本地模式要求操作人映射。"""

    admin_notification_write_enabled: bool = False
    admin_badge_write_enabled: bool = False
    admin_notification_write_database_url: SecretStr | None = None
    admin_badge_write_database_url: SecretStr | None = None
    admin_engagement_operator_map: dict[str, str] = Field(default_factory=dict)


class SeatingSettings(LocalSettings):
    """座位写入默认关闭，保留仅显式 true 开启的规则。"""

    seating_write_enabled: bool = False
    seating_write_database_url: SecretStr | None = None

    @field_validator("seating_write_enabled", mode="before")
    @classmethod
    def explicit_true(cls, value: object) -> bool:
        """兼容原先忽略大小写的 true，不扩大到数字或其他布尔别名。"""
        return value is True or isinstance(value, str) and value.lower() == "true"


class LibrarySettings(LocalSettings):
    """资料和目录使用相同的写入开关及专用连接。"""

    admin_library_write_enabled: bool = False
    admin_library_write_database_url: SecretStr | None = None


class MemberWriteSettings(LocalSettings):
    """成员资料写入使用专用数据库连接。"""

    admin_member_write_enabled: bool = False
    admin_member_write_database_url: SecretStr | None = None


class ProvisioningSettings(LocalSettings):
    """成员开户使用专用共享库连接。"""

    admin_member_account_import_enabled: bool = False
    admin_member_account_import_database_url: SecretStr | None = None


class AppointmentSettings(LocalSettings):
    """本端任命与撤任使用专用认证库连接。"""

    admin_appointment_write_enabled: bool = False
    admin_appointment_write_database_url: SecretStr | None = None


class CertificationWriteSettings(LocalSettings):
    """认证终审使用专用写库，旧连接仅供开发兼容。"""

    certification_write_enabled: bool = False
    certification_write_database_url: SecretStr | None = None
    certification_database_url: SecretStr | None = None


class ManualAwardSettings(LocalSettings):
    """人工授级使用独立于认证终审的写库。"""

    certification_manual_award_write_enabled: bool = False
    certification_manual_award_database_url: SecretStr | None = None


class Settings(
    DatabasePoolSettings,
    CourseWriteSettings,
    CourseVersionSettings,
    ConfirmationSettings,
    EngagementSettings,
    SeatingSettings,
    LibrarySettings,
    MemberWriteSettings,
    ProvisioningSettings,
    AppointmentSettings,
    CertificationWriteSettings,
    ManualAwardSettings,
):
    """读取应用设置，登录配置可以独立于健康检查提供。"""

    app_title: str = "卓工协会综合管理后台 API"
    auth_mode: Literal["local", "shared"] = "local"
    shared_auth_database_url: SecretStr | None = None
    database_url: SecretStr | None = None
    admin_account_create_enabled: bool = False
    admin_account_create_database_url: SecretStr | None = None
    admin_account_status_enabled: bool = False
    admin_account_status_database_url: SecretStr | None = None
    admin_role_change_enabled: bool = False
    admin_role_change_database_url: SecretStr | None = None
    admin_password_reset_enabled: bool = False
    admin_password_reset_database_url: SecretStr | None = None
    password_reset_enabled: bool = False
    password_reset_database_url: SecretStr | None = None
    learning_task_write_enabled: bool = False
    learning_database_url: SecretStr | None = None
    jwt_secret: SecretStr | None = None
    auth_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    cookie_secure: bool = False
    production_strict: bool = False
    learning_course_write_enabled: bool | None = None
    learning_route_write_enabled: bool = False
    learning_assignment_write_enabled: bool = False
    learning_course_write_database_url: SecretStr | None = None
    learning_route_write_database_url: SecretStr | None = None
    learning_task_write_database_url: SecretStr | None = None
    learning_assignment_write_database_url: SecretStr | None = None

    def learning_write_url(self, kind: Literal['course', 'route', 'task', 'assignment']) -> SecretStr | None:
        """按开关选择学习写库；只有旧版开发配置可回落到学习连接。"""
        if kind not in ('course', 'route', 'task', 'assignment'):
            raise ValueError('未知学习写入类型')
        enabled = getattr(self, f'learning_{kind}_write_enabled')
        if enabled is False or (self.production_strict and enabled is None):
            return None
        url = getattr(self, f'learning_{kind}_write_database_url')
        if url is None and not self.production_strict:
            url = self.learning_database_url
        return url if url and url.get_secret_value().strip() else None


class MigrationSettings(LocalSettings):
    """读取迁移和 seed 使用的独立数据库连接。"""

    migration_database_url: SecretStr | None = None


class RedisSettings(LocalSettings):
    """仅在需要异步或缓存能力时读取，原同步应用不依赖 Redis 配置。"""

    admin_redis_queue_enabled: bool = False
    admin_redis_cache_enabled: bool = False
    admin_async_task_enabled: bool = False
    admin_async_admission_enabled: bool = False
    admin_task_recovery_enabled: bool = False
    admin_task_cleanup_enabled: bool = False
    admin_async_export_enabled: bool = False
    admin_async_notification_enabled: bool = False
    admin_school_cache_enabled: bool = False

    admin_redis_queue_port: int | None = Field(default=None, ge=1, le=65535)
    admin_redis_cache_port: int | None = Field(default=None, ge=1, le=65535)
    admin_redis_queue_password: SecretStr | None = None
    admin_redis_cache_password: SecretStr | None = None
    admin_redis_pool_limit: int = Field(default=4, ge=1, le=32)
    admin_redis_connect_timeout: float = Field(default=0.25, gt=0, le=2)
    admin_redis_read_timeout: float = Field(default=0.5, gt=0, le=3)

    def canProcess(self, kind: str, *, business_enabled: bool, authorized: bool) -> bool:
        """接单和执行共用原业务许可及实时授权，未知类型始终拒绝。"""
        enabled = {
            "certificate-export": self.admin_async_export_enabled,
            "notification": self.admin_async_notification_enabled,
        }
        return (
            self.admin_redis_queue_enabled
            and self.admin_async_task_enabled
            and enabled.get(kind, False)
            and business_enabled is True
            and authorized is True
        )

    def maintenanceEnabled(self, action: str) -> bool:
        """补偿和清理独立于接单开关。"""
        if not self.admin_async_task_enabled:
            return False
        if action == "recovery":
            return self.admin_task_recovery_enabled and self.admin_redis_queue_enabled
        if action == "cleanup":
            return self.admin_task_cleanup_enabled
        return False
