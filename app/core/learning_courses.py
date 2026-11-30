"""在单个事务中写入共享课程及章节。"""

from collections.abc import Sequence
from datetime import datetime
from uuid import uuid4

from pydantic import Field
from sqlalchemy import text
from sqlalchemy.engine import Engine

from app.core.config import LocalSettings


class CourseWriteSettings(LocalSettings):
    """读取后台账号到业务创建人的映射配置。"""

    learning_course_creator_map: dict[str, str] = Field(default_factory=dict)
    learning_route_write_enabled: bool = False


class CreatorMissing(Exception):
    """学习库不存在配置所指定的业务创建人。"""


def insert_course(
    engine: Engine, *, creator: str, name: str, description: str | None, level: str, period: str,
    chapter_names: Sequence[str],
) -> tuple[str, str, datetime, list[dict[str, str]]]:
    """保存课程、适用期次及按提交顺序排列的章节。

    Returns:
        课程 ID、状态、更新时间和章节数据。

    Raises:
        CreatorMissing: 创建人不存在。
    """
    course_id = uuid4().hex
    chapters = [
        {"chapter_id": uuid4().hex, "name": chapter_name, "no": f"{pos:02d}"}
        for pos, chapter_name in enumerate(chapter_names, start=1)
    ]
    with engine.begin() as connection:
        connection.execute(text("SET LOCAL statement_timeout = '5s'"))
        if connection.scalar(text("SELECT account_id FROM zg.account WHERE account_id = :creator"),
                             {"creator": creator}) is None:
            raise CreatorMissing
        course = connection.execute(text("""
            INSERT INTO zg.course (course_id, name, description, level, status, created_by, created_at, updated_at)
            VALUES (:id, :name, :description, :level, 'active', :creator, now(), now())
            RETURNING status, updated_at
        """), {"id": course_id, "name": name, "description": description, "level": level,
               "creator": creator}).one()
        connection.execute(text("""
            INSERT INTO zg.course_cohort (course_id, cohort_id, pos) VALUES (:id, :period, 1)
        """), {"id": course_id, "period": period})
        if chapters:
            connection.execute(text("""
                INSERT INTO zg.chapter (course_id, chapter_id, pos, name, no)
                VALUES (:course_id, :chapter_id, :pos, :name, :no)
            """), [dict(chapter, course_id=course_id, pos=pos) for pos, chapter in enumerate(chapters, start=1)])
    return course_id, course.status, course.updated_at, chapters
