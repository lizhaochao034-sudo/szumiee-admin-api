"""读写学习库中的课程草稿并复用既有任务删除保护。"""

from collections import defaultdict
from datetime import timezone
from hashlib import sha256
import json
from uuid import UUID, uuid4

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.learning.course.storage import (
    AVAILABILITY_STATUS, AVAILABILITY_TIMESTAMP, ensureAdminActor, hasCourseAvailability,
)
from app.learning.task.storage import write_task
from app.learning.course.schemas import (
    Chapter, ChapterLibraryMaterial, ChapterLibrarySelection, ChapterReferenceLink, CourseDetail, Material, Task,
    TaskDelete,
)
from app.learning.version.schemas import CourseDraftDetail, CourseDraftUpdate, CourseMaterialAppend, DraftTask


COURSE_FIELDS = """
    c.course_id, c.name, c.description, c.status, c.updated_at,
    (SELECT count(*) FROM zg.chapter ch WHERE ch.course_id = c.course_id) AS chapter_count
"""
COURSE_DETAIL = "SELECT {fields}, c.level, {notes} AS material_notes FROM zg.course c WHERE c.course_id = :id"


def read_course(connection: Connection, course_id: str) -> CourseDetail:
    """从调用方的事务读取有序课程正文。

    Args:
        connection: 已开启事务的共享库连接。
        course_id: 课程业务编号。

    Returns:
        含期次、章节、任务及资料引用的课程正文。

    Raises:
        HTTPException: 课程不存在时返回 404。
    """
    params = {"id": course_id}
    notes = 'c.material_notes' if _has_material_notes(connection, 'SELECT') else 'NULL::text'
    query = COURSE_DETAIL.format(fields=COURSE_FIELDS, notes=notes)
    course = connection.execute(text(query), params).mappings().one_or_none()
    if course is None:
        raise HTTPException(status_code=404, detail="课程不存在")
    periods = connection.scalars(text("""
        SELECT cohort_id FROM zg.course_cohort WHERE course_id = :id ORDER BY pos, cohort_id
    """), params).all()
    chapters = connection.execute(text("""
        SELECT ch.chapter_id, ch.name, ch.no, to_jsonb(ch)->>'description' AS description,
               COALESCE(to_jsonb(ch)->'reference_links', '[]'::jsonb) AS reference_links
        FROM zg.chapter ch WHERE ch.course_id = :id ORDER BY ch.pos, ch.chapter_id
    """), params).mappings().all()
    tasks = connection.execute(text("""
        SELECT chapter_id, task_id, name, no, description, estimated_minutes,
               counts_toward_progress, requirement, xmin::text AS revision
        FROM zg.task WHERE course_id = :id ORDER BY chapter_id, pos, task_id
    """), params).mappings()
    # 任务按章节聚合，沿用查询给出的章内顺序。
    tasks_by_chapter: dict[str, list[Task]] = defaultdict(list)
    for row in tasks:
        tasks_by_chapter[row["chapter_id"]].append(Task.model_validate(row))
    materials = connection.execute(text("""
        SELECT name, oss_key, url, to_jsonb(m)->>'library_file_id' AS library_file_id,
               to_jsonb(m)->>'library_content_version' AS library_content_version
        FROM zg.course_material m WHERE course_id = :id ORDER BY pos, name, oss_key, url
    """), params).mappings()
    chapter_materials = _read_chapter_materials(connection, course_id)
    return CourseDetail(
        **course, periods=list(periods),
        chapters=[Chapter(**row, tasks=tasks_by_chapter[row["chapter_id"]],
                          library_materials=chapter_materials[row["chapter_id"]]) for row in chapters],
        materials=[Material.model_validate(row) for row in materials],
    )


def _has_chapter_materials(connection: Connection) -> bool:
    return bool(connection.scalar(text("SELECT to_regclass('zg.admin_chapter_library_material') IS NOT NULL")))


def _read_chapter_materials(connection: Connection, course_id: str) -> dict[str, list[ChapterLibraryMaterial]]:
    materials = defaultdict(list)
    if not _has_chapter_materials(connection):
        return materials
    rows = connection.execute(text("""
        SELECT chapter_id, library_file_id, library_content_version, name
        FROM zg.admin_chapter_library_material WHERE course_id = :course ORDER BY chapter_id, pos
    """), {"course": course_id}).mappings()
    for row in rows:
        chapter_id, fields = row["chapter_id"], dict(row)
        del fields["chapter_id"]
        materials[chapter_id].append(ChapterLibraryMaterial.model_validate(fields))
    return materials


def _library_lock_clause(connection: Connection, files: set[UUID]) -> str:
    """锁定所有通用资料，只有旧库才在调用方的查询中直接加锁。"""
    missing = connection.scalar(text(
        "SELECT pg_catalog.to_regprocedure('zg.zg5175_lock_course_library(pg_catalog.uuid[])') IS NULL"
    ))
    if missing:
        return "FOR SHARE OF f"

    locked = connection.scalars(
        text("SELECT * FROM zg.zg5175_lock_course_library(CAST(:files AS pg_catalog.uuid[]))"),
        {"files": sorted(files)},
    )

    # 缺失的文件即使在下一条查询前变为可用，也未取得行锁。
    if set(locked) != files:
        raise HTTPException(404, "资料或指定内容版本不可用")
    return ""


def _resolve_chapter_materials(
    connection: Connection, selections: set[tuple],
) -> dict[tuple, str]:
    """按文件 ID 顺序锁定通用资料，防止并发归档或交叉加锁。"""
    if not selections:
        return {}
    if not _has_chapter_materials(connection):
        raise HTTPException(503, "章节资料尚未接入，请联系数据库维护方")
    requested = sorted(selections)
    lock_clause = _library_lock_clause(connection, {file for file, _ in requested})
    rows = connection.execute(text(f"""
        WITH requested AS (
            SELECT * FROM unnest(CAST(:files AS uuid[]), CAST(:versions AS bigint[])) AS pair(file_id, content_version)
        )
        SELECT f.file_id, v.content_version, v.filename FROM requested r
        JOIN zg.admin_library_file f ON f.file_id = r.file_id
        JOIN zg.admin_library_file_version v ON v.file_id = r.file_id AND v.content_version = r.content_version
        WHERE f.archived_at IS NULL AND f.purpose = 'general'
        ORDER BY f.file_id, v.content_version {lock_clause}
    """), {"files": [file for file, _ in requested], "versions": [version for _, version in requested]}).tuples().all()
    names = {(file, version): name for file, version, name in rows}
    if names.keys() != selections:
        raise HTTPException(404, "资料或指定内容版本不可用")
    return names


def _chapter_material_keys(items: list[ChapterLibrarySelection]) -> list[tuple]:
    return [(item.library_file_id, item.library_content_version) for item in items]


def _replace_chapter_materials(
    connection: Connection, course_id: str, chapter_id: str, keys: list[tuple], names: dict[tuple, str],
) -> None:
    params = {"course": course_id, "chapter": chapter_id}
    connection.execute(text("""
        DELETE FROM zg.admin_chapter_library_material WHERE course_id = :course AND chapter_id = :chapter
    """), params)
    if keys:
        connection.execute(text("""
            INSERT INTO zg.admin_chapter_library_material
                (course_id, chapter_id, pos, library_file_id, library_content_version, name)
            VALUES (:course, :chapter, :pos, :file, :version, :name)
        """), [dict(params, pos=pos, file=file, version=version, name=names[(file, version)])
               for pos, (file, version) in enumerate(keys, 1)])


def _insert_materials(
    connection: Connection, course_id: str, materials: list[dict], start_pos: int = 1,
) -> None:
    """保存引用并锁定被绑定的资料，避免并发归档。"""
    pinned = [item for item in materials if item["library_file_id"] is not None]
    if pinned:
        lock_clause = _library_lock_clause(connection, {item["library_file_id"] for item in pinned})
        for item in sorted(pinned, key=lambda entry: str(entry["library_file_id"])):
            exists = connection.scalar(text(f"""
                SELECT 1 FROM zg.admin_library_file f JOIN zg.admin_library_file_version v USING (file_id)
                WHERE f.file_id = :library_file_id AND v.content_version = :library_content_version
                  AND f.archived_at IS NULL AND f.purpose = 'general'
                {lock_clause}
            """), item)
            if exists is None:
                raise HTTPException(404, "资料或指定内容版本不可用")
        statement = text("""
            INSERT INTO zg.course_material (course_id, pos, name, oss_key, url, library_file_id,
                                            library_content_version)
            VALUES (:course, :pos, :name, :oss_key, :url, :library_file_id, :library_content_version)
        """)
    else:
        statement = text("""
            INSERT INTO zg.course_material (course_id, pos, name, oss_key, url)
            VALUES (:course, :pos, :name, :oss_key, :url)
        """)
    if materials:
        connection.execute(statement, [dict(item, course=course_id, pos=pos)
                                       for pos, item in enumerate(materials, start_pos)])


def draft_detail(course: CourseDetail) -> CourseDraftDetail:
    """为草稿正文生成包含所有旧任务版本的稳定并发令牌。"""
    payload = course.model_dump(mode="json")
    if payload["material_notes"] is None:
        del payload["material_notes"]
    # 未绑定资料保留旧正文哈希，已发布草稿不会变成待发布。
    for item in payload["materials"]:
        if item["library_file_id"] is None:
            del item["library_file_id"]
            del item["library_content_version"]
    for chapter in payload["chapters"]:
        if chapter["description"] is None:
            del chapter["description"]
        if not chapter["reference_links"]:
            del chapter["reference_links"]
        if not chapter["library_materials"]:
            del chapter["library_materials"]
    payload["updated_at"] = course.updated_at.astimezone(timezone.utc).isoformat()
    revision = sha256(json.dumps(payload, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
    return CourseDraftDetail(**course.model_dump(), draft_revision=revision)


def withCourseAvailability(connection: Connection, draft: CourseDraftDetail) -> CourseDraftDetail:
    """给管理端叠加停用状态及时间，草稿并发令牌继续依据原正文。"""
    if not hasCourseAvailability(connection):
        return draft
    availability = connection.execute(text(f"""
        SELECT {AVAILABILITY_STATUS} AS status, {AVAILABILITY_TIMESTAMP} AS updated_at
        FROM zg.course c WHERE c.course_id = :id
    """), {"id": draft.course_id}).mappings().one()
    return draft.model_copy(update=dict(availability))


def copy_draft(
    connection: Connection, course_id: str, *, auth_mode: str, admin_id: str, admin_name: str,
) -> CourseDraftDetail:
    """复制课程正文，并以当前管理员记录副本的创建人。

    Args:
        connection: 当前课程版本写事务连接。
        course_id: 被复制课程的业务编号。
        auth_mode: 当前管理员认证模式。
        admin_id: 当前认证来源中的管理员 ID。
        admin_name: 当前认证来源返回的管理员姓名。

    Returns:
        不含历史发布和报名的新课程草稿。
    """
    source = read_course(connection, course_id)
    actor_id = ensureAdminActor(
        connection, auth_mode=auth_mode, source_admin_id=admin_id, display_name=admin_name,
    )
    target = uuid4().hex
    suffix = "（副本）"
    name = source.name.strip()[:120 - len(suffix)] + suffix
    connection.execute(text("""
        INSERT INTO zg.course (
            course_id, name, description, level, status, created_by, created_by_admin_actor_id,
            created_at, updated_at
        )
        VALUES (:id, :name, :description, :level, 'draft', NULL, :actor_id, now(), now())
    """), {"id": target, "name": name, "description": source.description, "level": source.level,
           "actor_id": actor_id})
    if source.material_notes is not None:
        _write_material_notes(connection, target, source.material_notes)
    params = {"source": course_id, "target": target}
    connection.execute(text("""
        INSERT INTO zg.course_cohort (course_id, cohort_id, pos)
        SELECT :target, cohort_id, pos FROM zg.course_cohort WHERE course_id = :source
    """), params)
    _insert_materials(connection, target, [material.model_dump() for material in source.materials])
    names = _resolve_chapter_materials(connection, {
        key for chapter in source.chapters for key in _chapter_material_keys(chapter.library_materials)
    })
    for pos, chapter in enumerate(source.chapters, 1):
        chapter_id = uuid4().hex
        connection.execute(text("""
            INSERT INTO zg.chapter (course_id, chapter_id, pos, name, no)
            VALUES (:course, :chapter, :pos, :name, :no)
        """), {"course": target, "chapter": chapter_id, "pos": pos, "name": chapter.name, "no": chapter.no})
        if chapter.description is not None:
            _write_chapter_description(connection, target, chapter_id, chapter.description)
        if chapter.reference_links:
            _write_chapter_reference_links(connection, target, chapter_id, chapter.reference_links)
        if chapter.library_materials:
            _replace_chapter_materials(connection, target, chapter_id,
                                       _chapter_material_keys(chapter.library_materials), names)
        if chapter.tasks:
            connection.execute(text("""
                INSERT INTO zg.task (course_id, chapter_id, task_id, pos, no, name, description,
                                     estimated_minutes, counts_toward_progress, requirement)
                VALUES (:course, :chapter, :task_id, :pos, :no, :name, :description,
                        :estimated_minutes, :counts_toward_progress, :requirement)
            """), [dict(task.model_dump(exclude={"task_id", "revision"}), course=target, chapter=chapter_id,
                        task_id=str(uuid4()), pos=task_pos) for task_pos, task in enumerate(chapter.tasks, 1)])
    return draft_detail(read_course(connection, target))


def _has_material_notes(connection: Connection, privilege: str) -> bool:
    """检查当前角色是否可以访问学习材料说明。"""
    return bool(connection.scalar(text("""
        SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'zg.course'::regclass
                       AND attname = 'material_notes' AND attnum > 0 AND NOT attisdropped
                       AND has_column_privilege(attrelid, attnum, :privilege))
    """), {"privilege": privilege}))


def _write_material_notes(connection: Connection, course_id: str, notes: str | None) -> None:
    """保存学习材料说明，未迁移的数据库返回明确错误。"""
    if not _has_material_notes(connection, 'UPDATE') or not _has_material_notes(connection, 'SELECT'):
        raise HTTPException(503, "学习材料说明字段尚未接入，请联系数据库维护方")
    connection.execute(text("""
        UPDATE zg.course SET material_notes = :notes WHERE course_id = :course
    """), {"course": course_id, "notes": notes})


def _write_chapter_description(
    connection: Connection, course_id: str, chapter_id: str, description: str | None,
) -> None:
    """保存章节要点，字段缺失时由调用方回滚。"""
    if not connection.scalar(text("""
        SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'zg.chapter'::regclass
                       AND attname = 'description' AND attnum > 0 AND NOT attisdropped)
    """)):
        raise HTTPException(503, "本章要点字段尚未接入，请联系数据库维护方")
    connection.execute(text("""
        UPDATE zg.chapter SET description = :description WHERE course_id = :course AND chapter_id = :chapter
    """), {"course": course_id, "chapter": chapter_id, "description": description})


def _write_chapter_reference_links(
    connection: Connection, course_id: str, chapter_id: str, links: list[ChapterReferenceLink],
) -> None:
    """保存有序链接，缺列时报告 503 并由调用方回滚。"""
    if not connection.scalar(text("""
        SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'zg.chapter'::regclass
                       AND attname = 'reference_links' AND attnum > 0 AND NOT attisdropped)
    """)):
        raise HTTPException(503, "本章参考链接字段尚未接入，请联系数据库维护方")
    connection.execute(text("""
        UPDATE zg.chapter SET reference_links = CAST(:links AS jsonb)
        WHERE course_id = :course AND chapter_id = :chapter
    """), {"course": course_id, "chapter": chapter_id, "links": json.dumps([link.model_dump() for link in links])})


def expect_draft(connection: Connection, course_id: str, expected_revision: str) -> CourseDraftDetail:
    """核对锁内读到的草稿版本，过期时要求客户端刷新。"""
    current = draft_detail(read_course(connection, course_id))
    if current.draft_revision != expected_revision:
        raise HTTPException(409, "课程草稿已更新，请重新读取")
    return current


def appendCourseMaterial(connection: Connection, course_id: str, body: CourseMaterialAppend) -> CourseDraftDetail:
    """在课程写锁内追加资料，保留全文与现有附件顺序。"""
    current = expect_draft(connection, course_id, body.expected_revision)
    if any(
        item.library_file_id == body.library_file_id
        and item.library_content_version == body.library_content_version
        for item in current.materials
    ):
        return current
    if len(current.materials) >= 200:
        raise HTTPException(409, "课程资料数量已达上限")
    params = {"course": course_id}
    pos = connection.execute(text("""
        SELECT COALESCE(MAX(pos), 0) + 1 FROM zg.course_material WHERE course_id = :course
    """), params).scalar_one()
    material = body.model_dump(exclude={"expected_revision"})
    _insert_materials(connection, course_id, [dict(material, oss_key=None, url=None)], start_pos=pos)
    connection.execute(text("""
        UPDATE zg.course SET updated_at = clock_timestamp() WHERE course_id = :course
    """), params)
    return draft_detail(read_course(connection, course_id))


def _guard_removal(connection: Connection, table: str, *known_children: str) -> None:
    """在阻止添加入站外键期间拒绝未预期的级联或置空行为。"""
    # 调用方仅传入本模块的固定表名；普通外键继续由 PostgreSQL 检查。
    connection.execute(text(f"LOCK TABLE zg.{table} IN ROW EXCLUSIVE MODE"))
    if connection.scalar(text("""
        SELECT EXISTS (
            SELECT 1 FROM pg_constraint WHERE contype = 'f'
              AND confrelid = CAST(:table AS regclass) AND confdeltype IN ('c', 'n', 'd')
              AND NOT EXISTS (SELECT 1 FROM unnest(CAST(:known_children AS text[])) AS child(name)
                              WHERE conrelid = to_regclass(child.name))
        )
    """), {"table": f"zg.{table}", "known_children": list(known_children)}):
        raise HTTPException(409, "课程关联约束不允许安全移除内容")


def _positions(connection: Connection, table: str, scope: str, params: dict, ids: list[str]) -> dict:
    """为移动的现有记录腾出位置，保留未移动记录的排序和编号。"""
    id_column = f"{table}_id"
    current = dict(connection.execute(text(f"""
        SELECT {id_column}, pos FROM zg.{table} WHERE {scope}
    """), params).tuples().all())
    base = max(max(current.values(), default=0), len(ids))
    moving = [identifier for pos, identifier in enumerate(ids, 1)
              if identifier in current and current[identifier] != pos]
    if moving:
        connection.execute(text(f"""
            UPDATE zg.{table} SET pos = :parked, no = :parked_no
            WHERE {scope} AND {id_column} = :identifier
        """), [dict(params, identifier=identifier, parked=base + pos, parked_no=f"{base + pos:02d}")
               for pos, identifier in enumerate(moving, 1)])
    return current


def _save_tasks(connection: Connection, course_id: str, chapter_id: str,
                old_tasks: list[Task], new_tasks: list[DraftTask]) -> None:
    """同步一章内的任务，复用旧接口的进度引用校验。"""
    old = {task.task_id: task for task in old_tasks}
    desired = [(task.task_id or str(uuid4()), task) for task in new_tasks]
    ids = {identifier for identifier, _ in desired}
    for identifier in sorted(old.keys() - ids):
        write_task(connection, course_id, chapter_id, identifier,
                   TaskDelete(expected_revision=old[identifier].revision), "delete")
    scope = "course_id = :course AND chapter_id = :chapter"
    params = {"course": course_id, "chapter": chapter_id}
    positions = _positions(connection, "task", scope, params, [identifier for identifier, _ in desired])
    for pos, (identifier, task) in enumerate(desired, 1):
        previous = old.get(identifier)
        values = task.model_dump(exclude={"task_id"})
        if previous and "requirement" not in task.model_fields_set:
            values["requirement"] = previous.requirement
        # 共享任务表以 0 存储未设置的预计用时。
        values["estimated_minutes"] = task.estimated_minutes or 0
        moved = positions.get(identifier) != pos
        if previous and not moved and all(getattr(previous, key) == value for key, value in values.items()):
            continue
        row = dict(params, **values, task=identifier, pos=pos, no=f"{pos:02d}" if moved else previous.no)
        if previous:
            requirement_set = ", requirement = :requirement" if previous.requirement != values["requirement"] else ""
            connection.execute(text(f"""
                UPDATE zg.task SET pos = :pos, no = :no, name = :name, description = :description,
                    estimated_minutes = :estimated_minutes, counts_toward_progress = :counts_toward_progress {requirement_set}
                WHERE {scope} AND task_id = :task
            """), row)
        else:
            connection.execute(text("""
                INSERT INTO zg.task (course_id, chapter_id, task_id, pos, no, name, description,
                                     estimated_minutes, counts_toward_progress, requirement)
                VALUES (:course, :chapter, :task, :pos, :no, :name, :description,
                        :estimated_minutes, :counts_toward_progress, :requirement)
            """), row)


def save_draft(connection: Connection, course_id: str, body: CourseDraftUpdate) -> CourseDraftDetail:
    """原子保存课程字段、章节任务和资料引用。

    Args:
        connection: 已持有课程写锁的共享库事务。
        course_id: 草稿所属课程编号。
        body: 按目标顺序排列的完整草稿和预期版本。

    Returns:
        保存后的正文及草稿版本。

    Raises:
        HTTPException: 所属关系不合法、版本已变化或删除将破坏既有引用。
    """
    current = expect_draft(connection, course_id, body.expected_revision)
    params = {"course": course_id}
    old = {chapter.chapter_id: chapter for chapter in current.chapters}
    desired = [(chapter.chapter_id or uuid4().hex, chapter) for chapter in body.chapters]
    for identifier, chapter in desired:
        if chapter.chapter_id is not None and identifier not in old:
            raise HTTPException(422, "章节不属于当前课程；新增章节应省略 ID")
        task_ids = {task.task_id for task in old[identifier].tasks} if identifier in old else set()
        if any(task.task_id is not None and task.task_id not in task_ids for task in chapter.tasks):
            raise HTTPException(422, "任务不属于当前章节；新增任务应省略 ID")

    changed_materials = {}
    for identifier, chapter in desired:
        previous = old.get(identifier)
        old_keys = _chapter_material_keys(previous.library_materials) if previous else []
        keys = _chapter_material_keys(chapter.library_materials) if "library_materials" in chapter.model_fields_set             else old_keys
        links = (chapter.reference_links if "reference_links" in chapter.model_fields_set
                 else previous.reference_links if previous else [])
        if len(keys) + len(links) > 100 or len({file for file, _ in keys}) != len(keys):
            raise HTTPException(422, "章节资料不可重复，资料和参考链接合计最多 100 项")
        if keys != old_keys:
            changed_materials[identifier] = keys
    names = _resolve_chapter_materials(connection, {key for keys in changed_materials.values() for key in keys})

    removed = old.keys() - {identifier for identifier, _ in desired}
    if removed:
        _guard_removal(connection, "chapter", "zg.task", "zg.admin_chapter_library_material")
    for identifier in sorted(removed):
        connection.execute(text("""
            SELECT 1 FROM zg.chapter WHERE course_id = :course AND chapter_id = :chapter FOR UPDATE
        """), dict(params, chapter=identifier))
        _save_tasks(connection, course_id, identifier, old[identifier].tasks, [])
        if connection.scalar(text("""
            SELECT 1 FROM zg.task WHERE course_id = :course AND chapter_id = :chapter LIMIT 1
        """), dict(params, chapter=identifier)):
            raise HTTPException(409, "课程章节已有其他任务，请重新读取")
        connection.execute(text("DELETE FROM zg.chapter WHERE course_id = :course AND chapter_id = :chapter"),
                           dict(params, chapter=identifier))

    positions = _positions(connection, "chapter", "course_id = :course", params,
                           [identifier for identifier, _ in desired])
    for pos, (identifier, chapter) in enumerate(desired, 1):
        previous = old.get(identifier)
        moved = positions.get(identifier) != pos
        row = dict(params, chapter=identifier, name=chapter.name, pos=pos,
                   no=f"{pos:02d}" if moved else previous.no)
        if previous is None:
            connection.execute(text("""
                INSERT INTO zg.chapter (course_id, chapter_id, name, pos, no)
                VALUES (:course, :chapter, :name, :pos, :no)
            """), row)
        elif moved or previous.name != chapter.name:
            connection.execute(text("""
                UPDATE zg.chapter SET name = :name, pos = :pos, no = :no
                WHERE course_id = :course AND chapter_id = :chapter
            """), row)
        old_description = previous.description if previous else None
        if "description" in chapter.model_fields_set and chapter.description != old_description:
            _write_chapter_description(connection, course_id, identifier, chapter.description)
        old_links = previous.reference_links if previous else []
        if "reference_links" in chapter.model_fields_set and chapter.reference_links != old_links:
            _write_chapter_reference_links(connection, course_id, identifier, chapter.reference_links)
        if identifier in changed_materials:
            _replace_chapter_materials(connection, course_id, identifier, changed_materials[identifier], names)
        _save_tasks(connection, course_id, identifier, previous.tasks if previous else [], chapter.tasks)

    materials = [material.model_dump() for material in body.materials]
    fields = body.model_dump(include={"name", "description", "level"})
    if materials != [material.model_dump() for material in current.materials]:
        if current.materials:
            _guard_removal(connection, "course_material")
            connection.execute(text("DELETE FROM zg.course_material WHERE course_id = :course"), params)
        if materials:
            _insert_materials(connection, course_id, materials)
    notes = body.material_notes or None
    if "material_notes" in body.model_fields_set and notes != current.material_notes:
        _write_material_notes(connection, course_id, notes)
    updated = read_course(connection, course_id)
    if updated != CourseDetail.model_validate(current.model_dump()) or any(
        getattr(current, key) != value for key, value in fields.items()
    ):
        connection.execute(text("""
            UPDATE zg.course SET name = :name, description = :description, level = :level,
                updated_at = clock_timestamp() WHERE course_id = :course
        """), dict(params, **fields))
        updated = read_course(connection, course_id)
    return draft_detail(updated)

