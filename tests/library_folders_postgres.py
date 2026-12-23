"""在一次性 PostgreSQL 中验证资料目录写入及回读。"""

import os
from uuid import uuid4

from postgres_fixture import ROOT, run_isolated
from fastapi import FastAPI, HTTPException, Request
from pydantic import ValidationError

from app.auth.schemas import Identity
from app.core.config import Settings
from app.library import folder_repository as repo, folder_schemas as s
from app.library.repository import folder_transaction


def expect_conflict(request, admin, operation):
    """断言冲突由事务入口转为 409，并回滚尝试的操作。"""
    try:
        with folder_transaction(request, admin) as db:
            operation(db)
    except HTTPException as exc:
        assert exc.status_code == 409, exc.detail
    else:
        raise AssertionError("操作应当产生冲突")


def scenario(owner):
    """覆盖同级重名、防环、归档、版本检查及活跃文件引用。"""
    owner.execute("CREATE SCHEMA zg")
    owner.execute((ROOT / "migrations/shared/admin_library_folders.sql").read_text(encoding="utf-8"))
    owner.execute("""CREATE TABLE zg.admin_library_file (
        file_id uuid PRIMARY KEY, folder_id uuid REFERENCES zg.admin_library_folder, archived_at timestamptz
    )""")
    os.environ["ADMIN_LIBRARY_WRITE_ENABLED"] = "true"
    os.environ["ADMIN_LIBRARY_WRITE_DATABASE_URL"] = os.environ["DATABASE_URL"]
    app = FastAPI()
    app.state.settings = Settings(_env_file=None)
    request = Request({"type": "http", "app": app})
    admin = Identity(id="operator", name="管理员", role="super_admin")
    with folder_transaction(request, admin) as db:
        root = repo.create_folder(db, s.CreateFolder(kind="general", name="资料"))
        child = repo.create_folder(db, s.CreateFolder(parent_id=root.folder_id, kind="general", name="子目录"))
        assert repo.list_folders(db, root.folder_id, "general", False, 0, 1) == ([child], None)
    expect_conflict(request, admin, lambda db: repo.create_folder(db, s.CreateFolder(kind="general", name="资料")))
    expect_conflict(request, admin, lambda db: repo.update_folder(db, root.folder_id,
                    s.UpdateFolder(expected_version=1, parent_id=child.folder_id)))
    expect_conflict(request, admin, lambda db: repo.update_folder(db, root.folder_id,
                    s.UpdateFolder(expected_version=1, archived=True)))
    with folder_transaction(request, admin) as db:
        moved = repo.update_folder(db, child.folder_id, s.UpdateFolder(expected_version=1, parent_id=None))
        assert moved.parent_id is None and moved.version == 2
    expect_conflict(request, admin, lambda db: repo.update_folder(db, child.folder_id,
                    s.UpdateFolder(expected_version=1, name="过期更新")))
    file_id = uuid4()
    owner.execute("INSERT INTO zg.admin_library_file VALUES (%s, %s, NULL)", (file_id, root.folder_id))
    expect_conflict(request, admin, lambda db: repo.update_folder(db, root.folder_id,
                    s.UpdateFolder(expected_version=1, archived=True)))
    owner.execute("UPDATE zg.admin_library_file SET archived_at = now() WHERE file_id = %s", (file_id,))
    with folder_transaction(request, admin) as db:
        hidden = repo.update_folder(db, root.folder_id, s.UpdateFolder(expected_version=1, archived=True))
        assert hidden.archived_at is not None and hidden.version == 2
        assert repo.list_folders(db, None, None, False, 0, 10) == ([moved], None)
        restored = repo.update_folder(db, root.folder_id, s.UpdateFolder(expected_version=2, archived=False))
        assert restored.archived_at is None and restored.version == 3
    for name in ("a/b", "a\\b", "a\x00b"):
        try:
            s.CreateFolder(kind="general", name=name)
        except ValidationError:
            pass
        else:
            raise AssertionError("目录名必须拒绝路径分隔符和控制字符")


if __name__ == "__main__":
    run_isolated(scenario)
    print("资料目录隔离 PostgreSQL 回归通过")
