"""资料文件请求和响应模型。"""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, model_validator

from app.learning.common import Description, MAX_OFFSET, reject_invalid_text

Purpose = Literal["general", "avatar", "template"]
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255),
                  AfterValidator(reject_invalid_text)]
Category = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80),
                     AfterValidator(reject_invalid_text)]
TargetID = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_.:-]{1,128}$")]
Version = Annotated[int, Field(ge=1, lt=2**63 - 1)]
RefKind = Literal["course", "certification", "notification", "badge", "avatar"]


class FileQuery(BaseModel):
    """以目录、关键词、用途和分类筛选可见资料。"""

    model_config = ConfigDict(extra="forbid")
    folder_id: UUID | None = None
    root_only: bool = False
    q: Title | None = None
    purpose: Purpose | None = None
    category: Category | None = None
    include_references: bool = False
    offset: int = Field(0, ge=0, le=MAX_OFFSET)
    limit: int = Field(20, ge=1, le=100)

    @model_validator(mode="after")
    def validate_folder(self):
        """不允许同时筛选指定目录和根目录。"""
        if self.root_only and self.folder_id:
            raise ValueError("目录与根目录筛选不能同时使用")
        return self


class Reference(BaseModel):
    """由资料库维护的业务引用标识。"""

    model_config = ConfigDict(extra="forbid")
    kind: RefKind
    target_id: TargetID


class UploadInput(BaseModel):
    """创建资料或追加二进制版本所需的表单元数据。"""

    purpose: Purpose
    folder_id: UUID | None = None
    title: Title | None = None
    description: Description | None = None
    replace_file_id: UUID | None = None
    expected_version: Version | None = None

    @model_validator(mode="after")
    def validate_replacement(self):
        """替换必须提供预期版本并保留原资料的标题和目录。"""
        if (self.replace_file_id is None) != (self.expected_version is None):
            raise ValueError("替换目标和预期版本必须同时提供")
        if self.replace_file_id and (self.title is not None or self.description is not None):
            raise ValueError("请使用资料编辑接口修改标题或说明")
        return self


class EditFile(BaseModel):
    """修改说明、标题、分类、目录和资料库引用。"""

    model_config = ConfigDict(extra="forbid")
    expected_version: Annotated[Version, Field(strict=True)]
    title: Title | None = None
    category: Category | None = None
    description: Description | None = None
    folder_id: UUID | None = None
    add_references: list[Reference] = Field(default_factory=list, max_length=100)
    remove_references: list[Reference] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def validate_change(self):
        """要求有效变更，并拒绝同一引用的重复或冲突操作。"""
        if "title" in self.model_fields_set and self.title is None:
            raise ValueError("标题不能为空")
        if not (self.model_fields_set & {"title", "category", "description", "folder_id"}
                or self.add_references or self.remove_references):
            raise ValueError("请提供待编辑的字段")
        changes = self.add_references + self.remove_references
        if len({(ref.kind, ref.target_id) for ref in changes}) != len(changes):
            raise ValueError("引用变更重复")
        return self


class FileSummary(BaseModel):
    """资料当前元数据，不含正文和内部存储地址。"""

    file_id: UUID
    folder_id: UUID | None
    title: str
    description: str | None
    category: str | None
    purpose: Purpose
    version: int
    content_version: int
    filename: str
    media_type: str
    size_bytes: int
    created_at: datetime
    updated_at: datetime
    reference_count: int | None = None


class FileDetail(FileSummary):
    """当前资料元数据及调用者可见引用。"""

    references: list[Reference]


class RouteArchiveFile(BaseModel):
    """归档路线保留的发布中可验证的资料固定版本。"""

    route_id: str
    route_name: str
    file_id: UUID
    title: str
    filename: str
    content_version: Annotated[int, Field(ge=1)]


class RouteArchivePage(BaseModel):
    """按可见资料固定版本分页，并报告保留快照的已知缺口。"""

    items: list[RouteArchiveFile]
    next_offset: int | None
    partial: bool


class CourseUsage(BaseModel):
    """固定引用所在的课程、可选章节及版本。"""

    course_id: str
    course_name: str
    source: Literal["draft", "published"]
    course_version_id: UUID | None
    course_version_number: int | None
    chapter_id: str | None
    chapter_name: str | None
    content_version: int = Field(gt=0)


class FileReadDetail(FileDetail):
    """仅供 GET 的资料详情，附当前可见的课程固定引用。"""

    course_usages: list[CourseUsage] | None = Field(
        description="有业务权限的管理员可见的课程草稿及历史发布版本的固定引用。null 表示不可见或来源不可用，[] 表示无匹配引用。",
    )


class ArchivedFile(BaseModel):
    """归档后的资料标识、时间和并发版本。"""

    file_id: UUID
    archived_at: datetime
    version: int
