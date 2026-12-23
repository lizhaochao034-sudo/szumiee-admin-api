"""持久化资料目录并在同一事务校验树结构。"""

from uuid import UUID, uuid4

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.library import folder_schemas as s

_COLUMNS = "folder_id, parent_id, kind, name, archived_at, version"
_TABLE = "zg.admin_library_folder"


def list_folders(db: Connection, parent_id: UUID | None, kind: str | None,
                 include_archived: bool, offset: int, limit: int) -> tuple[list[s.Folder], int | None]:
    """查询直接子节点，根列表使用空父节点。"""
    if parent_id is not None:
        _get(db, parent_id, lock=False, include_archived=include_archived)
    rows = db.execute(text(f"""
        SELECT {_COLUMNS} FROM {_TABLE}
        WHERE parent_id IS NOT DISTINCT FROM CAST(:parent AS uuid)
          AND (CAST(:kind AS text) IS NULL OR kind = :kind)
          AND (:include_archived OR archived_at IS NULL)
        ORDER BY kind, lower(name), folder_id
        LIMIT :fetch OFFSET :offset
    """), {"parent": parent_id, "kind": kind, "include_archived": include_archived,
           "fetch": limit + 1, "offset": offset}).mappings().all()
    next_offset = offset + limit if len(rows) > limit and offset + limit <= 1_000_000 else None
    return [s.Folder.model_validate(row) for row in rows[:limit]], next_offset


def count_child_folders(db: Connection, folder_ids: list[UUID]) -> dict[UUID, int]:
    """按目录批量统计直接且未归档的子目录。"""
    rows = db.execute(text(f"""
        SELECT parent_id, count(*) FROM {_TABLE}
        WHERE parent_id = ANY(CAST(:ids AS uuid[])) AND archived_at IS NULL
        GROUP BY parent_id
    """), {"ids": folder_ids}).all()
    return dict(rows)


def folder_path(db: Connection, folder_id: UUID) -> list[s.Folder]:
    """读取完整可见路径，拒绝包含归档节点、断链或循环的目录。"""
    rows = db.execute(text(f"""
        WITH RECURSIVE ancestors AS (
            SELECT {_COLUMNS}, ARRAY[folder_id] AS visited
            FROM {_TABLE} WHERE folder_id = :id AND archived_at IS NULL
            UNION ALL
            SELECT f.folder_id, f.parent_id, f.kind, f.name, f.archived_at, f.version,
                   array_append(a.visited, f.folder_id)
            FROM {_TABLE} f JOIN ancestors a ON f.folder_id = a.parent_id
            WHERE f.archived_at IS NULL AND NOT f.folder_id = ANY(a.visited)
        )
        SELECT {_COLUMNS} FROM ancestors ORDER BY cardinality(visited) DESC
    """), {"id": folder_id}).mappings().all()
    if not rows or rows[0]["parent_id"] is not None:
        raise HTTPException(404, "目录不存在")
    return [s.Folder.model_validate(row) for row in rows]


def _get(db: Connection, folder_id: UUID, *, lock: bool, include_archived: bool = True) -> s.Folder:
    """读取目录，写入时锁住目录以协调文件入库。"""
    suffix = " FOR UPDATE" if lock else ""
    row = db.execute(text(f"SELECT {_COLUMNS} FROM {_TABLE} WHERE folder_id = :id{suffix}"),
                     {"id": folder_id}).mappings().one_or_none()
    if row is None or (not include_archived and row["archived_at"] is not None):
        raise HTTPException(404, "目录不存在")
    return s.Folder.model_validate(row)


def _validate_parent(db: Connection, parent_id: UUID | None, kind: str, child_id: UUID) -> None:
    """检查目标父目录可用、分类一致且移动后无环。"""
    if parent_id is None:
        return
    parent = _get(db, parent_id, lock=True, include_archived=False)
    if parent.kind != kind:
        raise HTTPException(409, "不能移动至其他分类的目录")
    cycle = db.scalar(text(f"""
        WITH RECURSIVE ancestors(folder_id, parent_id) AS (
            SELECT folder_id, parent_id FROM {_TABLE} WHERE folder_id = :parent
            UNION
            SELECT f.folder_id, f.parent_id FROM {_TABLE} f
            JOIN ancestors a ON a.parent_id = f.folder_id
        )
        SELECT EXISTS (SELECT FROM ancestors WHERE folder_id = :child)
    """), {"parent": parent_id, "child": child_id})
    if cycle:
        raise HTTPException(409, "目录不能移入自身或下级目录")


def create_folder(db: Connection, body: s.CreateFolder) -> s.Folder:
    """校验父节点后创建目录，由唯一索引防止同级重名。"""
    folder_id = uuid4()
    _validate_parent(db, body.parent_id, body.kind, folder_id)
    row = db.execute(text(f"""
        INSERT INTO {_TABLE} (folder_id, parent_id, kind, name)
        VALUES (:id, :parent_id, :kind, :name) RETURNING {_COLUMNS}
    """), {"id": folder_id, **body.model_dump()}).mappings().one()
    return s.Folder.model_validate(row)


def update_folder(db: Connection, folder_id: UUID, body: s.UpdateFolder) -> s.Folder:
    """按版本改名、移动、归档或恢复一个节点。

    Args:
        db: 持有目录树写锁的数据库事务。
        folder_id: 要修改的目录标识。
        body: 预期版本和显式提交的更改。

    Returns:
        更新后的目录及新版本，无实际变化时保留原版本。
    """
    current = _get(db, folder_id, lock=True)
    if current.version != body.expected_version:
        raise HTTPException(409, "目录已变更，请刷新后重试")
    archived = current.archived_at is not None
    target_archived = body.archived if body.archived is not None else archived
    parent = body.parent_id if "parent_id" in body.model_fields_set else current.parent_id
    name = body.name if body.name is not None else current.name
    if (parent, name, target_archived) == (current.parent_id, current.name, archived):
        return current
    if parent != current.parent_id or not target_archived:
        _validate_parent(db, parent, current.kind, folder_id)
    if target_archived and not archived:
        children = db.scalar(text(f"SELECT EXISTS (SELECT FROM {_TABLE} WHERE parent_id = :id AND archived_at IS NULL)"),
                             {"id": folder_id})
        files = db.scalar(text("SELECT to_regclass('zg.admin_library_file') IS NOT NULL")) and db.scalar(text("""
            SELECT EXISTS (SELECT FROM zg.admin_library_file WHERE folder_id = :id AND archived_at IS NULL)
        """), {"id": folder_id})
        if children or files:
            raise HTTPException(409, "请先移动或归档该目录下的资料和子目录")
    row = db.execute(text(f"""
        UPDATE {_TABLE} SET parent_id = :parent, name = :name, version = version + 1,
            archived_at = CASE WHEN :archived THEN COALESCE(archived_at, now()) ELSE NULL END
        WHERE folder_id = :id RETURNING {_COLUMNS}
    """), {"id": folder_id, "parent": parent, "name": name, "archived": target_archived}).mappings().one()
    return s.Folder.model_validate(row)
