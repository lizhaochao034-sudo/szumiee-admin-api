"""课程和章节任务的请求与响应模型。"""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.learning.common import Description, Level, Name

# 创建接口只开放指定期次，课程详情仍返回共享库中的实际期次。
Period = Literal["2026-2027"]
TaskRequirement = Literal["required", "optional"]


class Course(BaseModel):
    course_id: str
    name: str
    description: str | None
    status: str
    updated_at: datetime
    chapter_count: int


class Task(BaseModel):
    revision: str
    task_id: str
    name: str
    no: str
    description: str | None
    estimated_minutes: int
    counts_toward_progress: bool
    requirement: TaskRequirement | None


class Chapter(BaseModel):
    chapter_id: str
    name: str
    no: str
    tasks: list[Task]


class Material(BaseModel):
    name: str
    oss_key: str | None
    url: str | None


class CourseDetail(Course):
    level: str | None
    periods: list[str]
    chapters: list[Chapter]
    materials: list[Material]


class ChapterCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Name


class CourseCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Name
    description: Description | None = None
    level: Level
    period: Period
    chapters: list[ChapterCreate] = Field(default_factory=list, max_length=100)


class CourseCreated(CourseDetail):
    level: Level
    period: Period


class TaskInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Name
    description: Description = ""
    # 学时按 30 分钟递增，严格整数避免自动转换字符串或布尔值。
    estimated_minutes: int = Field(gt=0, le=2147483647, multiple_of=30, strict=True)
    counts_toward_progress: bool = Field(strict=True)


class TaskCreate(TaskInput):
    task_id: UUID
    requirement: TaskRequirement = "required"


# 更新和删除都使用读取响应中的 revision 检查并发编辑。
class TaskDelete(BaseModel):
    model_config = ConfigDict(extra="forbid")
    expected_revision: Annotated[str, StringConstraints(min_length=1, max_length=32)]


class TaskUpdate(TaskInput):
    expected_revision: Annotated[str, StringConstraints(min_length=1, max_length=32)]
    requirement: TaskRequirement = Field(
        default_factory=lambda: "required", description="省略时保留原值，包括旧任务的空值。",
    )
