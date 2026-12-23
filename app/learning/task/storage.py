"""共享章节任务的事务操作。"""
from fastapi import HTTPException
from sqlalchemy import text

FIELDS = (
    "task_id, name, no, description, estimated_minutes, counts_toward_progress, "
    "requirement, xmin::text AS revision"
)
TASK_COLUMNS = "ARRAY['course_id', 'chapter_id', 'task_id']::name[]"
SCOPE = "course_id = :course AND chapter_id = :chapter"
TASK_SCOPE = SCOPE + " AND task_id = :task"
TASK_FOREIGN_KEYS = text(f"""
    SELECT c.conrelid = 'zg.task_progress'::regclass
       AND c.confdeltype = 'c' AND c.convalidated AND NOT c.condeferrable
       AND ARRAY(
            SELECT a.attname FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, pos)
            JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
            ORDER BY k.pos
       ) = {TASK_COLUMNS}
       AND ARRAY(
            SELECT a.attname FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, pos)
            JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum
            ORDER BY k.pos
       ) = {TASK_COLUMNS}
    FROM pg_constraint c
    WHERE c.contype = 'f' AND c.confrelid = 'zg.task'::regclass
""")


def lock_course_draft(connection, course_id: str) -> None:
    """在同一课程的独立草稿和逐任务写入口之间串行化事务。

    Args:
        connection: 已开启写事务的共享库连接。
        course_id: 所属课程 ID。
    """
    connection.execute(text("""
        SELECT pg_advisory_xact_lock(1463950018, hashtext(:course_id))
    """), {"course_id": course_id})


def write_task(connection, course, chapter, task, body, operation):
    """锁定课程及章节后处理任务，保留既有编号和顺序。

    Args:
        connection: 当前写事务的共享库连接。
        course: 所属课程 ID。
        chapter: 所属章节 ID。
        task: 要操作的任务 ID。
        body: 创建数据、更新数据或删除所需版本。
        operation: 操作类型，由上游传入 create、update 或 delete。

    Returns:
        创建和更新返回任务记录，删除返回 None。

    Raises:
        HTTPException: 章节或任务不存在，或者版本、编号、关联数据冲突。
    """
    lock_course_draft(connection, course)
    params = dict(course=course, chapter=chapter, task=task)
    exists = connection.scalar(text(f"SELECT 1 FROM zg.chapter WHERE {SCOPE} FOR UPDATE"), params)
    if not exists:
        raise HTTPException(404, "课程章节不存在")
    if operation == "delete":
        # 提前取得 DELETE 所需的表锁，与新增入站外键的 SHARE ROW EXCLUSIVE 互斥。
        connection.execute(text("LOCK TABLE zg.task IN ROW EXCLUSIVE MODE"))
    row = connection.execute(text(f"""
        SELECT {FIELDS} FROM zg.task WHERE {TASK_SCOPE} FOR UPDATE
    """), params).mappings().one_or_none()
    if operation == "create":
        values = body.model_dump(exclude={"task_id"})
        values["estimated_minutes"] = body.estimated_minutes or 0
        if row:
            if all(row[key] == value for key, value in values.items()):
                return row
            raise HTTPException(409, "任务编号已存在，请重新读取")
        pos = connection.scalar(text(f"SELECT COALESCE(MAX(pos), 0) + 1 FROM zg.task WHERE {SCOPE}"), params)
        return connection.execute(text(f"""
            INSERT INTO zg.task (course_id, chapter_id, task_id, pos, no, name, description,
                                 estimated_minutes, counts_toward_progress, requirement)
            VALUES (:course, :chapter, :task, :pos, :no, :name, :description,
                    :estimated_minutes, :counts_toward_progress, :requirement)
            RETURNING {FIELDS}
        """), dict(params, **values, pos=pos, no=f"{pos:02}")).mappings().one()
    if row is None:
        raise HTTPException(404, "任务不存在")
    if row["revision"] != body.expected_revision:
        raise HTTPException(409, "任务已被更新，请重新读取")
    if operation == "update":
        values = body.model_dump(exclude={"expected_revision"})
        values["estimated_minutes"] = body.estimated_minutes or 0
        requirement_set = ""
        if "requirement" in body.model_fields_set:
            requirement_set = ", requirement = :requirement"
        else:
            values.pop("requirement")
        return connection.execute(text(f"""
            UPDATE zg.task SET name = :name, description = :description,
              estimated_minutes = :estimated_minutes, counts_toward_progress = :counts_toward_progress
              {requirement_set}
            WHERE {TASK_SCOPE} RETURNING {FIELDS}
        """), dict(params, **values)).mappings().one()
    # 待办只有任务 ID，保守检查所有同 ID 引用，并阻止检查后提交新待办。
    if connection.scalar(text("SELECT pg_catalog.to_regprocedure('zg.zg5175_lock_course_todo()') IS NULL")):
        connection.execute(text("LOCK TABLE zg.todo IN SHARE MODE"))
    else:
        # 已部署时必须取得受限函数的锁，权限或执行失败由外层事务回滚。
        connection.execute(text("SELECT zg.zg5175_lock_course_todo()"))
    if connection.scalar(text("SELECT 1 FROM zg.todo WHERE task_id = :task LIMIT 1"), params):
        raise HTTPException(409, "任务已有学员待办引用，无法删除")
    # 任务的 FOR UPDATE 与插入进度时外键取得的 FOR KEY SHARE 互斥。
    # 这里另起语句，可以看到等待行锁期间提交的进度。
    if connection.scalar(text(f"SELECT 1 FROM zg.task_progress WHERE {TASK_SCOPE} LIMIT 1"), params):
        raise HTTPException(409, "任务已有学员进度，无法删除")
    # 发布与删除共用课程锁；按完整键检查所有已发布版本，不依赖是否已报名。
    if connection.scalar(text("SELECT to_regclass('zg.admin_course_version')")) is not None:
        published = connection.scalar(
            text("""
                SELECT 1 FROM zg.admin_course_version
                WHERE course_id = :course AND status = 'published'
                  AND snapshot @> jsonb_build_object('chapters', jsonb_build_array(
                      jsonb_build_object('chapter_id', CAST(:chapter AS text), 'tasks',
                          jsonb_build_array(jsonb_build_object('task_id', CAST(:task AS text))))))
                LIMIT 1
            """),
            params,
        )
        if published:
            raise HTTPException(409, "任务已被发布版本引用，无法删除")
    # 只允许已知的三列级联外键。缺失、改变或新增约束时均拒绝删除。
    if connection.scalars(TASK_FOREIGN_KEYS).all() != [True]:
        raise HTTPException(409, "任务表关联约束与预期不符，暂无法删除")
    connection.execute(text(f"DELETE FROM zg.task WHERE {TASK_SCOPE}"), params)
    return None
