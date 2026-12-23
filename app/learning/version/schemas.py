"""定义课程草稿和发布版本的数据模型。"""

from datetime import datetime
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import AfterValidator, AwareDatetime, BaseModel, BeforeValidator, ConfigDict, Field, StringConstraints, model_validator

from app.learning.common import Description, Level, Name, reject_invalid_text
from app.learning.course.schemas import (
    ChapterLibrarySelection, ChapterReferenceLink, CourseDetail, TaskEstimate, TaskRequirement,
)

DraftRevision = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
BusinessId = Annotated[str, StringConstraints(min_length=1, max_length=200), AfterValidator(reject_invalid_text)]
Reference = Annotated[str, StringConstraints(min_length=1, max_length=2048), AfterValidator(reject_invalid_text)]


def _requireTimestampString(value: object) -> str:
    if not isinstance(value, str) or 'T' not in value:
        raise ValueError("须提交带时区的日期时间字符串")
    return value


class CourseAvailabilityUpdate(BaseModel):
    """指定停用状态和从课程接口读到的并发时间。"""

    model_config = ConfigDict(extra="forbid")
    disabled: bool = Field(strict=True)
    expected_updated_at: Annotated[AwareDatetime, BeforeValidator(_requireTimestampString)]


class CourseAvailabilityResult(BaseModel):
    """返回课程有效状态及新的并发时间。"""

    course_id: str
    status: str
    updated_at: datetime


class DraftTask(BaseModel):
    """表示草稿任务，新增时省略任务 ID。"""

    model_config = ConfigDict(extra="forbid")
    task_id: BusinessId | None = None
    name: Name
    description: Description | None = None
    estimated_minutes: TaskEstimate | None
    counts_toward_progress: bool = Field(strict=True)
    requirement: TaskRequirement | None = "required"


class DraftChapter(BaseModel):
    """表示章节及按提交顺序排列的任务。"""

    model_config = ConfigDict(extra="forbid")
    chapter_id: BusinessId | None = None
    name: Name
    description: Description | None = None
    reference_links: list[ChapterReferenceLink] = Field(
        default_factory=list,
        max_length=100,
        description="省略时保留原值；空数组清空；按提交顺序保存。",
    )
    library_materials: list[ChapterLibrarySelection] = Field(
        default_factory=list, max_length=100, description="省略保留原值；空数组清空；按提交顺序保存。",
    )
    tasks: list[DraftTask] = Field(max_length=200)

    @model_validator(mode="after")
    def unique_tasks(self) -> "DraftChapter":
        """验证同一章节的现有任务 ID 不重复。"""
        task_ids = [task.task_id for task in self.tasks if task.task_id is not None]
        if len(task_ids) != len(set(task_ids)):
            raise ValueError("章节内任务 ID 重复")
        return self


class DraftMaterial(BaseModel):
    """表示现有课程资料引用字段。"""

    model_config = ConfigDict(extra="forbid")
    name: Name
    oss_key: Reference | None = None
    url: Reference | None = None
    library_file_id: UUID | None = None
    library_content_version: int | None = Field(default=None, strict=True, ge=1, lt=2**63 - 1)

    @model_validator(mode="after")
    def valid_reference(self) -> "DraftMaterial":
        """校验资料至少有一种来源，外部链接仅接受 HTTP(S)。"""
        if self.library_file_id is not None or self.library_content_version is not None:
            if (self.library_file_id is None or self.library_content_version is None or
                    self.oss_key is not None or self.url is not None):
                raise ValueError("资料文件与内容版本须配对，且不能与其他来源并用")
            return self
        if self.oss_key is None and self.url is None:
            raise ValueError("资料应包含对象键或链接")
        if self.url is not None:
            parts = urlsplit(self.url)
            if parts.scheme not in ("https", "http") or not parts.hostname or parts.username is not None:
                raise ValueError("资料链接应为不含用户信息的 HTTP(S) URL")
        return self


class CourseMaterialAppend(ChapterLibrarySelection):
    """向指定修订的课程草稿追加一个资料版本。"""

    expected_revision: DraftRevision
    name: Name


class CourseDraftUpdate(BaseModel):
    """以课程草稿版本检查并发，并按完整有序正文保存。"""

    model_config = ConfigDict(extra="forbid")
    expected_revision: DraftRevision
    name: Name
    description: Description | None
    material_notes: Description | None = None
    level: Level | None
    chapters: list[DraftChapter] = Field(max_length=100)
    materials: list[DraftMaterial] = Field(max_length=200)

    @model_validator(mode="after")
    def unique_chapters(self) -> "CourseDraftUpdate":
        """约束章节 ID 唯一及单次提交的累计任务数。"""
        ids = [chapter.chapter_id for chapter in self.chapters if chapter.chapter_id is not None]
        if len(ids) != len(set(ids)):
            raise ValueError("课程章节 ID 重复")
        if sum(len(chapter.tasks) for chapter in self.chapters) > 1000:
            raise ValueError("课程任务数不能超过 1000")
        return self


class CourseDraftDetail(CourseDetail):
    """提供课程详情及保存、发布使用的草稿版本。"""

    draft_revision: DraftRevision


class CourseVersionCreate(BaseModel):
    """指定要发布的草稿版本及选填说明。"""

    model_config = ConfigDict(extra="forbid")
    expected_revision: DraftRevision
    release_notes: Description | None = None


class CourseVersionSummary(BaseModel):
    """显示供路线选择的课程版本摘要。"""

    course_id: str
    version_id: UUID
    version_number: int
    draft_revision: DraftRevision
    name: str
    status: Literal["published"]
    published_at: datetime
    release_notes: str | None


class CourseVersionDetail(CourseVersionSummary):
    """返回发布时固化的课程完整正文。"""

    snapshot: CourseDetail

