"""资料文件持久化、读取范围和版本事务。"""

from collections.abc import Iterator
from contextlib import contextmanager
from time import monotonic
from uuid import UUID, uuid4

from fastapi import HTTPException, Request
from pydantic import SecretStr, ValidationError
from sqlalchemy import text
from sqlalchemy.engine import Connection, RowMapping
from sqlalchemy.exc import DBAPIError, IntegrityError, SQLAlchemyError

from app.auth.schemas import Identity
from app.core.config import LibrarySettings
from app.core.database import ROLES, initializeReadSnapshot
from app.learning.common import MAX_OFFSET, Page
from app.learning.dependencies import learning_engine
from app.learning.diagnostics import database_unavailable
from app.library.schemas import (
    ArchivedFile, CourseUsage, EditFile, FileDetail, FileQuery, FileReadDetail, FileSummary, Reference, UploadInput,
)
from app.library.uploads import Upload


def library_write_url(request: Request) -> SecretStr | None:
    """读出资料与目录共用的已开启写连接，不回落到读取角色。"""
    settings = request.app.state.settings
    config = settings if settings.production_strict else LibrarySettings()
    url = config.admin_library_write_database_url
    if config.admin_library_write_enabled and url and url.get_secret_value().strip():
        return url
    return None


def require_write(request: Request, admin: Identity) -> SecretStr:
    """检查管理员和资料写开关，在读取上传体前拒绝禁用请求。"""
    if admin.role not in ROLES:
        raise HTTPException(403, "无权写入资料")
    url = library_write_url(request)
    if url is None:
        raise HTTPException(503, "资料写入尚未开放")
    return url


@contextmanager
def folder_transaction(request: Request, admin: Identity) -> Iterator[Connection]:
    """限定目录维护角色并串行化树结构变动。

    Yields:
        设置语句超时并取得事务级目录锁的连接。
    """
    if not admin.business_admin:
        raise HTTPException(403, "无权维护资料目录")
    url = library_write_url(request)
    if url is None:
        raise HTTPException(503, "资料目录写入尚未启用")
    try:
        with learning_engine(url.get_secret_value()).begin() as db:
            db.execute(text("SET TRANSACTION ISOLATION LEVEL READ COMMITTED, READ WRITE"))
            db.execute(text("SET LOCAL statement_timeout = '5s'"))
            db.execute(text("SELECT pg_advisory_xact_lock(1463950017, 2)"))
            yield db
    except IntegrityError as exc:
        if getattr(exc.orig, "sqlstate", None) == "23505":
            raise HTTPException(409, "同一分类和位置已有同名目录") from None
        raise HTTPException(503, "资料目录暂不可用") from None
    except (ValueError, SQLAlchemyError):
        raise HTTPException(503, "资料目录暂不可用") from None


@contextmanager
def transaction(request: Request, admin: Identity, *, write_source: SecretStr | None = None) -> Iterator[Connection]:
    """取得限制了等待/执行时间的资料事务。

    Args:
        request: 提供业务库连接地址和路由诊断上下文。
        admin: 当前已认证身份。
        write_source: 写入资格检查返回的专用数据库地址。

    Yields:
        可读或可写的 PostgreSQL 连接。

    Raises:
        HTTPException: 身份越权返回 403，配置或数据库异常返回 503。
    """
    if admin.role not in ROLES:
        raise HTTPException(403, "无权查看资料")
    started = monotonic()
    action = "library.write" if write_source is not None else "library.read"
    settings = request.app.state.settings
    source = write_source if write_source is not None else settings.learning_database_url
    if source is None:
        raise database_unavailable(request, action, started, "资料数据库尚未配置")
    try:
        with learning_engine(source.get_secret_value()).begin() as connection:
            if write_source is None:
                initializeReadSnapshot(connection)
            else:
                connection.execute(text("SET TRANSACTION ISOLATION LEVEL READ COMMITTED, READ WRITE"))
                connection.execute(text("SET LOCAL statement_timeout = '5s'"))
            yield connection
    except (ValueError, SQLAlchemyError) as error:
        raise database_unavailable(request, action, started, "资料数据库暂不可用", error) from None


_SUMMARY = """
    SELECT f.file_id, f.folder_id, f.title, f.description, f.category, f.purpose, f.version,
           f.content_version, v.filename, v.media_type, v.size_bytes, f.created_at, f.updated_at
    FROM zg.admin_library_file AS f
    JOIN zg.admin_library_file_version AS v USING (file_id, content_version)
"""
_VISIBLE = "f.archived_at IS NULL AND (:all_files OR f.owner_id = :actor)"


def _scope(request: Request, admin: Identity) -> dict:
    """将登录来源纳入所有者标识，避免两种认证模式 ID 互相冒用。"""
    return {"actor": f"{request.app.state.settings.auth_mode}:{admin.id}", "all_files": admin.business_admin}


def count_files_by_folder(
    connection: Connection,
    request: Request,
    admin: Identity,
    folder_ids: list[UUID],
) -> dict[UUID, int] | None:
    """按资料文件的可见范围统计各目录直接挂载的活跃文件。"""
    return _read_folder_counts(connection, f"""
        SELECT f.folder_id, count(*) FROM zg.admin_library_file AS f
        WHERE f.folder_id = ANY(CAST(:ids AS uuid[])) AND {_VISIBLE}
        GROUP BY f.folder_id
    """, {**_scope(request, admin), "ids": folder_ids})


def count_files_by_subtree(
    connection: Connection,
    request: Request,
    admin: Identity,
    root_ids: list[UUID],
) -> dict[UUID, int] | None:
    """批量统计本页根目录下活跃且可见的文件。"""
    # UNION 按 (root_id, folder_id) 去重，使目录重复或成环时也能终止。
    return _read_folder_counts(connection, f"""
        WITH RECURSIVE subtree(root_id, folder_id) AS (
            SELECT folder_id, folder_id FROM zg.admin_library_folder
            WHERE folder_id = ANY(CAST(:ids AS uuid[])) AND parent_id IS NULL AND archived_at IS NULL
            UNION
            SELECT subtree.root_id, child.folder_id
            FROM subtree JOIN zg.admin_library_folder AS child ON child.parent_id = subtree.folder_id
            WHERE child.archived_at IS NULL
        )
        SELECT subtree.root_id, count(*)
        FROM subtree JOIN zg.admin_library_file AS f USING (folder_id)
        WHERE {_VISIBLE}
        GROUP BY subtree.root_id
    """, {**_scope(request, admin), "ids": root_ids})


def _read_folder_counts(connection: Connection, statement: str, params: dict) -> dict[UUID, int] | None:
    # 文件来源与目录独立部署，失败的文件查询不能使外层只读事务失效。
    try:
        with connection.begin_nested():
            rows = connection.execute(text(statement), params).all()
    except DBAPIError as exc:
        # 缺表、缺列、权限不足、锁不可用或语句超时均表示本次无法给出文件统计。
        if not exc.connection_invalidated and getattr(exc.orig, "sqlstate", None) in {
            "42P01", "42703", "42501", "55P03", "57014",
        }:
            return None
        raise
    return dict(rows)


def list_files(connection: Connection, request: Request, admin: Identity, query: FileQuery) -> Page[FileSummary]:
    """分页查询活跃文件并按同一权限统计本页可见引用。"""
    rows = connection.execute(text(_SUMMARY + f"""
        WHERE {_VISIBLE}
          AND (NOT :root_only OR f.folder_id IS NULL)
          AND (CAST(:folder_id AS uuid) IS NULL OR f.folder_id = :folder_id)
          AND (CAST(:purpose AS text) IS NULL OR f.purpose = :purpose)
          AND (CAST(:category AS text) IS NULL OR f.category = :category)
          AND (CAST(:q AS text) IS NULL OR strpos(lower(f.title), lower(:q)) > 0
               OR strpos(lower(v.filename), lower(:q)) > 0)
        ORDER BY f.updated_at DESC, f.file_id LIMIT :fetch OFFSET :offset
    """), {**_scope(request, admin), **query.model_dump(), "fetch": query.limit + 1}).mappings().all()
    summaries = [FileSummary.model_validate(row) for row in rows[:query.limit]]
    if query.include_references and summaries:
        count_rows = connection.execute(text("""
            SELECT file_id, count(*) FROM zg.admin_library_file_reference
            WHERE file_id = ANY(CAST(:ids AS uuid[])) AND (:all_files OR owner_id = :actor)
            GROUP BY file_id
        """), {**_scope(request, admin), "ids": [item.file_id for item in summaries]}).all()
        counts = {file_id: count for file_id, count in count_rows}
        for item in summaries:
            item.reference_count = counts.get(item.file_id, 0)
    end = query.offset + query.limit
    return Page[FileSummary](items=summaries, next_offset=end if len(rows) > query.limit and end <= MAX_OFFSET else None)


def detail(connection: Connection, request: Request, admin: Identity, file_id: UUID) -> FileDetail:
    """返回当前资料和调用者可见的资料库引用。"""
    params = {**_scope(request, admin), "id": file_id}
    row = connection.execute(text(_SUMMARY + f"WHERE f.file_id = :id AND {_VISIBLE}"), params).mappings().first()
    if row is None:
        raise HTTPException(404, "资料不存在")
    refs = connection.execute(text("""
        SELECT kind, target_id FROM zg.admin_library_file_reference
        WHERE file_id = :id AND (:all_files OR owner_id = :actor) ORDER BY kind, target_id
    """), params).mappings().all()
    return FileDetail(**row, reference_count=len(refs), references=[Reference.model_validate(ref) for ref in refs])


# 只展开命中归档检测条件的历史快照，章节名和版本号均来自该快照对应的发布记录。
_COURSE_SNAPSHOT_BINDING = """
        snapshot @> jsonb_build_object('materials', jsonb_build_array(
            jsonb_build_object('library_file_id', CAST(:id AS text))))
           OR snapshot @> jsonb_build_object('chapters', jsonb_build_array(jsonb_build_object(
               'library_materials', jsonb_build_array(jsonb_build_object('library_file_id', CAST(:id AS text))))))
"""
_COURSE_USAGES = f"""
    WITH published AS MATERIALIZED (
        SELECT course_id, name, version_id, version_number, snapshot
        FROM zg.admin_course_version
        WHERE status = 'published' AND ({_COURSE_SNAPSHOT_BINDING})
    ), usages AS (
        SELECT c.course_id, c.name AS course_name, 'draft' AS source,
               NULL::uuid AS course_version_id, NULL::bigint AS course_version_number,
               NULL::text AS chapter_id, NULL::text AS chapter_name, m.library_content_version AS content_version
        FROM zg.course_material m JOIN zg.course c USING (course_id)
        WHERE m.library_file_id = :id
        UNION
        SELECT c.course_id, c.name, 'draft', NULL, NULL, ch.chapter_id, ch.name, m.library_content_version
        FROM zg.admin_chapter_library_material m
        JOIN zg.chapter ch USING (course_id, chapter_id) JOIN zg.course c USING (course_id)
        WHERE m.library_file_id = :id
        UNION
        SELECT v.course_id, v.name, 'published', v.version_id, v.version_number, NULL, NULL,
               CAST(m.value->>'library_content_version' AS bigint)
        FROM published v CROSS JOIN LATERAL jsonb_path_query(v.snapshot, 'strict $.materials[*]', '{{}}', true) AS m(value)
        WHERE m.value @> jsonb_build_object('library_file_id', CAST(:id AS text))
        UNION
        SELECT v.course_id, v.name, 'published', v.version_id, v.version_number,
               ch.value->>'chapter_id', ch.value->>'name', CAST(m.value->>'library_content_version' AS bigint)
        FROM published v
        CROSS JOIN LATERAL jsonb_path_query(v.snapshot, 'strict $.chapters[*]', '{{}}', true) AS ch(value)
        CROSS JOIN LATERAL jsonb_path_query(ch.value, 'strict $.library_materials[*]', '{{}}', true) AS m(value)
        WHERE m.value @> jsonb_build_object('library_file_id', CAST(:id AS text))
    )
    SELECT * FROM usages
    ORDER BY course_id, source, course_version_number DESC, chapter_id NULLS FIRST, content_version
"""


def read_file_detail(connection: Connection, request: Request, admin: Identity, file_id: UUID) -> FileReadDetail:
    """先按现有资料范围取详情，再为有业务权限的管理员读取课程草稿和发布版本的固定引用。"""
    file = detail(connection, request, admin, file_id)
    # 课程创建人和发布人均不是资料库的登录来源限定所有者，普通管理员无法安全归属课程引用。
    usages = _read_course_usages(connection, file_id) if admin.business_admin else None
    return FileReadDetail(**file.model_dump(), course_usages=usages)


def _read_course_usages(connection: Connection, file_id: UUID) -> list[CourseUsage] | None:
    try:
        with connection.begin_nested():
            # 如数据库角色受行级规则过滤，返回未知而不是把不完整结果当成全部引用。
            connection.execute(text("SET LOCAL row_security = off"))
            rows = connection.execute(text(_COURSE_USAGES), {"id": file_id}).mappings().all()
    except DBAPIError as exc:
        # 附加查询失败时回滚到保存点，文件详情仍可正常返回。
        if not exc.connection_invalidated and getattr(exc.orig, "sqlstate", None) in {
            "42P01", "42703", "42501", "55P03", "57014", "22P02", "22003",
        }:
            return None
        raise
    try:
        return [CourseUsage.model_validate(row) for row in rows]
    except ValidationError:
        return None


def content(connection: Connection, request: Request, admin: Identity,
            file_id: UUID, content_version: int | None = None) -> RowMapping:
    """在同一读取中按文件当前可见范围获取指定版本或当前版本。"""
    row = connection.execute(text(f"""
        SELECT v.filename, v.media_type, v.size_bytes, v.content
        FROM zg.admin_library_file AS f
        JOIN zg.admin_library_file_version AS v ON v.file_id = f.file_id
            AND v.content_version = coalesce(:content_version, f.content_version)
        WHERE f.file_id = :id AND {_VISIBLE}
    """), {**_scope(request, admin), "id": file_id, "content_version": content_version}).mappings().first()
    if row is None:
        raise HTTPException(404, "资料不存在")
    return row


def _lock_folder(connection: Connection, folder_id: UUID | None) -> None:
    """与目录归档互斥，确认写入目的目录仍活跃。"""
    if folder_id is not None and connection.scalar(text("""
        SELECT folder_id FROM zg.admin_library_folder WHERE folder_id = :id AND archived_at IS NULL FOR UPDATE
    """), {"id": folder_id}) is None:
        raise HTTPException(404, "资料目录不存在或已归档")


def _lock_file(connection: Connection, scope: dict, file_id: UUID, expected_version: int) -> RowMapping:
    """锁定可见文件并拒绝使用过期版本执行的写入。"""
    row = connection.execute(text(f"""
        SELECT f.version, f.content_version, f.folder_id, f.purpose FROM zg.admin_library_file AS f
        WHERE f.file_id = :id AND {_VISIBLE} FOR UPDATE
    """), {**scope, "id": file_id}).mappings().first()
    if row is None:
        raise HTTPException(404, "资料不存在")
    if row.version != expected_version:
        raise HTTPException(409, "资料版本已变化，请刷新后重试")
    return row


def save_upload(connection: Connection, request: Request, admin: Identity,
                payload: UploadInput, upload: Upload) -> FileDetail:
    """创建资料或追加不可变版本，同事务更新当前版本指针。"""
    scope = _scope(request, admin)
    if payload.replace_file_id is None:
        _lock_folder(connection, payload.folder_id)
        file_id = uuid4()
        version = 1
        connection.execute(text("""
            INSERT INTO zg.admin_library_file (file_id, folder_id, owner_id, title, purpose, description)
            VALUES (:id, :folder, :actor, :title, :purpose, :description)
        """), {**scope, "id": file_id, "folder": payload.folder_id, "title": payload.title or upload.filename,
               "purpose": payload.purpose, "description": payload.description})
    else:
        file_id = payload.replace_file_id
        assert payload.expected_version is not None
        current = _lock_file(connection, scope, file_id, payload.expected_version)
        if payload.purpose != current.purpose or (payload.folder_id is not None and payload.folder_id != current.folder_id):
            raise HTTPException(422, "替换内容须保留原资料用途和目录")
        _lock_folder(connection, current.folder_id)
        version = current.content_version + 1
        connection.execute(text("""
            UPDATE zg.admin_library_file SET version = version + 1, content_version = :version, updated_at = now()
            WHERE file_id = :id
        """), {"id": file_id, "version": version})
    connection.execute(text("""
        INSERT INTO zg.admin_library_file_version
            (file_id, content_version, filename, media_type, size_bytes, content, actor_id)
        VALUES (:id, :version, :filename, :media, :size, :content, :actor)
    """), {**scope, "id": file_id, "version": version, "filename": upload.filename, "media": upload.media_type,
           "size": len(upload.content), "content": upload.content})
    return detail(connection, request, admin, file_id)


def edit(connection: Connection, request: Request, admin: Identity, file_id: UUID, patch: EditFile) -> FileDetail:
    """原子修改资料元数据和可管理的引用，保留当前内容版本。"""
    scope = _scope(request, admin)
    _lock_file(connection, scope, file_id, patch.expected_version)
    updates = patch.model_dump(exclude_unset=True, include={"title", "description", "category", "folder_id"})
    if "folder_id" in updates:
        _lock_folder(connection, patch.folder_id)
    for ref in patch.remove_references:
        params = {**scope, **ref.model_dump(), "id": file_id}
        removed = connection.execute(text("""
            DELETE FROM zg.admin_library_file_reference WHERE file_id = :id AND kind = :kind AND target_id = :target_id
            AND (:all_files OR owner_id = :actor) RETURNING 1
        """), params).scalar_one_or_none()
        if removed is None:
            raise HTTPException(404, "待移除的资料引用不存在")
    for ref in patch.add_references:
        params = {**scope, **ref.model_dump(), "id": file_id}
        inserted = connection.execute(text("""
            INSERT INTO zg.admin_library_file_reference (file_id, kind, target_id, owner_id)
            VALUES (:id, :kind, :target_id, :actor) ON CONFLICT DO NOTHING RETURNING 1
        """), params).scalar_one_or_none()
        if inserted is None:
            raise HTTPException(409, "无法重复建立资料引用")
    assignments = [f"{key} = :{key}" for key in updates]
    assignments.extend(["version = version + 1", "updated_at = now()"])
    connection.execute(text("UPDATE zg.admin_library_file SET " + ", ".join(assignments) + " WHERE file_id = :id"),
                       {**updates, "id": file_id})
    return detail(connection, request, admin, file_id)


def archive(connection: Connection, request: Request, admin: Identity,
            file_id: UUID, expected_version: int) -> ArchivedFile:
    """归档资料并保留内容和历史版本。

    Args:
        connection: 当前资料写入事务。
        request: 提供认证来源的请求。
        admin: 发起归档的管理员。
        file_id: 待归档资料标识。
        expected_version: 客户端最后读取的资料版本。

    Returns:
        归档时间和更新后的资料版本。

    Raises:
        HTTPException: 资料不可见、版本过期或仍被引用。
    """
    _lock_file(connection, _scope(request, admin), file_id, expected_version)
    if connection.scalar(text("SELECT 1 FROM zg.admin_library_file_reference WHERE file_id = :id LIMIT 1"),
                         {"id": file_id}) is not None:
        raise HTTPException(409, "资料仍存在业务引用")
    has_course_bindings = connection.scalar(text("""
        SELECT EXISTS (SELECT 1 FROM pg_attribute
            WHERE attrelid = to_regclass('zg.course_material') AND attname = 'library_file_id' AND NOT attisdropped)
    """))
    if has_course_bindings and connection.scalar(text("""
        SELECT 1 FROM zg.course_material WHERE library_file_id = :id LIMIT 1
    """), {"id": file_id}) is not None:
        raise HTTPException(409, "资料仍被课程草稿引用")
    has_chapter_bindings = connection.scalar(text(
        "SELECT to_regclass('zg.admin_chapter_library_material') IS NOT NULL"
    ))
    if has_chapter_bindings and connection.scalar(text("""
        SELECT 1 FROM zg.admin_chapter_library_material WHERE library_file_id = :id LIMIT 1
    """), {"id": file_id}) is not None:
        raise HTTPException(409, "资料仍被课程章节草稿引用")
    has_course_versions = connection.scalar(text("SELECT to_regclass('zg.admin_course_version') IS NOT NULL"))
    if has_course_versions and connection.scalar(text(f"""
        SELECT 1 FROM zg.admin_course_version
        WHERE {_COURSE_SNAPSHOT_BINDING}
        LIMIT 1
    """), {"id": file_id}) is not None:
        raise HTTPException(409, "资料仍被课程发布版本引用")
    has_badge_icons = connection.scalar(text("SELECT to_regclass('zg.admin_badge_icon') IS NOT NULL"))
    if has_badge_icons and connection.scalar(text("""
        SELECT 1 FROM zg.admin_badge_icon WHERE file_id = :id LIMIT 1
    """), {"id": file_id}) is not None:
        raise HTTPException(409, "资料仍被徽章图标引用")
    row = connection.execute(text("""
        UPDATE zg.admin_library_file SET archived_at = now(), updated_at = now(), version = version + 1
        WHERE file_id = :id RETURNING file_id, archived_at, version
    """), {"id": file_id}).mappings().one()
    return ArchivedFile.model_validate(row)

