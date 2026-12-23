"""使用独立维护连接，在共享库创建一次性初始管理员。"""

import argparse
from getpass import getpass
import os
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.core.database import database_engine
from app.core.security import password_hasher


def create_super_admin(url: str, database: str, password: str) -> bool:
    """创建超级管理员；若登录名已存在，则保留账号和密码。

    Args:
        url: 具有账号插入权限的维护连接。
        database: 执行前用于核对的数据库名称。
        password: 用户交付用的临时密码。

    Returns:
        True 表示成功创建，False 表示登录名已存在。
    """
    if len(password) != 8:
        raise ValueError("初始密码必须为 8 位。")
    engine = database_engine(url)
    try:
        with engine.begin() as connection:
            connection.execute(text("SET LOCAL statement_timeout = '5s'"))
            if connection.scalar(text("SELECT current_database()")) != database:
                raise ValueError("连接的数据库名称与预期不符。")
            result = connection.execute(
                text("""
                    INSERT INTO zg.admin_account (admin_account_id, account, name, password_hash, role)
                    VALUES (:id, 'super_admin', '超级管理员', :password_hash, 'super_admin')
                    ON CONFLICT (account) DO NOTHING
                """),
                {"id": str(uuid4()), "password_hash": password_hasher.hash(password)},
            )
        return result.rowcount == 1
    finally:
        engine.dispose()


def main() -> None:
    """接收初始密码并报告写入结果，避免回显数据库凭据。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", default="zhuogong_dev")
    args = parser.parse_args()
    url = os.environ.get("SHARED_ADMIN_BOOTSTRAP_DATABASE_URL")
    if not url:
        parser.error("请设置 SHARED_ADMIN_BOOTSTRAP_DATABASE_URL。")
    password = getpass("初始密码（8 位）：")
    try:
        inserted = create_super_admin(url, args.database, password)
    except ValueError as error:
        parser.exit(1, f"{error}\n" if str(error) in {"初始密码必须为 8 位。", "连接的数据库名称与预期不符。"} else "维护连接配置无效。\n")
    except SQLAlchemyError:
        parser.exit(1, "管理员初始化失败，请核对连接、账号表和维护权限。\n")
    if not inserted:
        parser.exit(1, "super_admin 已存在，请核对现有账号。\n")
    print("super_admin 已创建。")


if __name__ == "__main__":
    main()
