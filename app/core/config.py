"""读取本端应用和迁移配置。"""

from typing import Literal

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class LocalSettings(BaseSettings):
    """接受环境变量及本地 .env，忽略属于其他命令的设置。"""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")


class Settings(LocalSettings):
    """读取应用设置，登录配置可以独立于健康检查提供。"""

    app_title: str = "卓工协会综合管理后台 API"
    auth_mode: Literal["local", "shared"] = "local"
    shared_auth_database_url: SecretStr | None = None
    database_url: SecretStr | None = None
    learning_task_write_enabled: bool = False
    learning_database_url: SecretStr | None = None
    jwt_secret: SecretStr | None = None
    auth_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    cookie_secure: bool = False


class MigrationSettings(LocalSettings):
    """读取迁移和 seed 使用的独立数据库连接。"""

    migration_database_url: SecretStr | None = None
