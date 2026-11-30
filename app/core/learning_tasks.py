"""共享章节任务的事务操作。"""
from fastapi import HTTPException
from sqlalchemy import text

FIELDS = "task_id, name, no, description, estimated_minutes, counts_toward_progress, xmin::text AS revision"
SCOPE = "course_id = :course AND chapter_id = :chapter"


def write_task(connection, course, chapter, task, body, operation):
    """锁定章节后处理任务，保留既有编号和顺序。"""
    params = dict(course=course, chapter=chapter, task=task)
    exists = connection.scalar(text(f"SELECT 1 FROM zg.chapter WHERE {SCOPE} FOR UPDATE"), params)
    if not exists:
        raise HTTPException(404, "课程章节不存在")
    row = connection.execute(text(f"SELECT {FIELDS} FROM zg.task WHERE {SCOPE} AND task_id = :task FOR UPDATE"), params).mappings().one_or_none()
    if operation == "create":
        values = body.model_dump(exclude={"task_id"})
        if row:
            if all(row[key] == value for key, value in values.items()):
                return row
            raise HTTPException(409, "任务编号已存在，请重新读取")
        pos = connection.scalar(text(f"SELECT COALESCE(MAX(pos), 0) + 1 FROM zg.task WHERE {SCOPE}"), params)
        return connection.execute(text(f"""
            INSERT INTO zg.task (course_id, chapter_id, task_id, pos, no, name, description,
                                 estimated_minutes, counts_toward_progress)
            VALUES (:course, :chapter, :task, :pos, :no, :name, :description,
                    :estimated_minutes, :counts_toward_progress)
            RETURNING {FIELDS}
        """), dict(params, **values, pos=pos, no=f"{pos:02}")).mappings().one()
    if row is None:
        raise HTTPException(404, "任务不存在")
    if row["revision"] != body.expected_revision:
        raise HTTPException(409, "任务已被更新，请重新读取")
    if operation == "update":
        return connection.execute(text(f"""
            UPDATE zg.task SET name = :name, description = :description,
              estimated_minutes = :estimated_minutes, counts_toward_progress = :counts_toward_progress
            WHERE {SCOPE} AND task_id = :task RETURNING {FIELDS}
        """), dict(params, **body.model_dump(exclude={"expected_revision"}))).mappings().one()
    if connection.scalar(text("SELECT to_regclass('zg.todo')")):
        connection.execute(text("LOCK TABLE zg.todo IN SHARE MODE"))
        if connection.scalar(text("SELECT 1 FROM zg.todo WHERE task_id = :task LIMIT 1"), params):
            raise HTTPException(409, "任务已有学员待办引用，无法删除")
    # 共享库当前无入站外键。新增外键后保守停止删除，避免级联丢失记录。
    if connection.scalar(text("SELECT 1 FROM pg_constraint WHERE contype = 'f' AND confrelid = 'zg.task'::regclass LIMIT 1")):
        raise HTTPException(409, "任务表存在其他关联约束，暂无法删除")
    connection.execute(text(f"DELETE FROM zg.task WHERE {SCOPE} AND task_id = :task"), params)
    return None
