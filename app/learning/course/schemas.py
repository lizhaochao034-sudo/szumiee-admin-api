"""课程和章节任务的请求与响应模型。"""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, HttpUrl, StringConstraints, TypeAdapter, UUID4

from app.learning.common import Description, Level, Name, reject_invalid_text

# 创建接口只开放指定期次，课程详情仍返回共享库中的实际期次。
Period = Literal["2026-2027"]
TaskRequirement = Literal["required", "optional"]
TaskEstimate = Annotated[int, Field(ge=1, le=1440, strict=True)]


class Course(BaseModel):
    course_id: str
    name: str
    description: str | None
    status: str
    updated_at: datetime
    chapter_count: int


class CourseCatalogEntry(Course):
    """课程目录额外返回最近一次发布的版本号。"""

    latest_version_number: int | None = None


class Task(BaseModel):
    revision: str
    task_id: str
    name: str
    no: str
    description: str | None
    estimated_minutes: int
    counts_toward_progress: bool
    requirement: TaskRequirement | None


_HTTP_URL = TypeAdapter(HttpUrl)


def _validate_reference_url(value: str) -> str:
    """校验外部链接并保留原始拼写，避免改变链接含义。"""
    reject_invalid_text(value)
    if any(char.isspace() or ord(char) < 32 or ord(char) == 127 or char == "\\" for char in value):
        raise ValueError("章节参考链接不能包含空白、控制字符或反斜杠")
    parsed = _HTTP_URL.validate_python(value)
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("章节参考链接应为不含用户信息的完整 HTTP(S) URL")
    return value


class ChapterReferenceLink(BaseModel):
    """章节内显示的外部参考链接。"""

    model_config = ConfigDict(extra="forbid")
    name: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=180),
        AfterValidator(reject_invalid_text),
    ]
    url: Annotated[
        str,
        StringConstraints(max_length=2048, pattern=r"^[Hh][Tt][Tt][Pp][Ss]?://[^/]"),
        AfterValidator(_validate_reference_url),
    ]

    description: Annotated[
        str,
        StringConstraints(max_length=1000),
        AfterValidator(reject_invalid_text),
    ] = Field(default="", exclude_if=lambda value: value == "")


class ChapterLibrarySelection(BaseModel):
    """指定章节资料的固定内容版本。"""

    model_config = ConfigDict(extra="forbid")
    library_file_id: UUID
    library_content_version: int = Field(strict=True, ge=1, lt=2**63 - 1)


class ChapterLibraryMaterial(ChapterLibrarySelection):
    """为章节返回绑定时的版本文件名。"""

    name: str


class Chapter(BaseModel):
    chapter_id: str
    name: str
    no: str
    description: str | None = None
    reference_links: list[ChapterReferenceLink] = Field(
        default_factory=list,
        max_length=100,
        description="按保存顺序返回；无链接、旧库缺列或旧快照缺字段时返回空数组。",
    )
    library_materials: list[ChapterLibraryMaterial] = Field(
        default_factory=list, max_length=100, description="按保存顺序返回；旧库或旧快照无绑定时返回空数组。",
    )
    tasks: list[Task]


class Material(BaseModel):
    name: str
    oss_key: str | None
    url: str | None
    library_file_id: UUID | None = None
    library_content_version: int | None = None


class CourseDetail(Course):
    material_notes: str | None = None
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
    client_request_id: UUID4 | None = Field(default=None, description="同一管理员重试建课时沿用的 UUID v4")
    require_course_version: bool = Field(default=False, description="独立课程编辑器在建课前要求版本写入可用")


class CourseCreated(CourseDetail):
    level: Level
    period: Period


class TaskInput(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Name
    description: Description = ""
    estimated_minutes: TaskEstimate | None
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

