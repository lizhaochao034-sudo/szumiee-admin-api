"""定义目录浏览、创建及带版本的修改模型。"""

from datetime import datetime
from typing import Annotated
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

Kind = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^[a-z][a-z0-9_-]{0,31}$")]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128,
                                       pattern=r"^[^/\\\x00-\x1f\x7f]+$")]


class Folder(BaseModel):
    """目录的父节点、分类、归档状态及当前版本。"""

    folder_id: UUID
    parent_id: UUID | None
    kind: str
    name: str
    archived_at: datetime | None
    version: int


class FolderWithCounts(Folder):
    """目录及其直接子级的活跃数量。"""

    child_folder_count: Annotated[int, Field(ge=0, description="直接活跃子目录数")]
    file_count: Annotated[int, Field(ge=0)] | None = Field(description="直接活跃且可见的文件数；文件来源不可读时为 null")


class FolderListItem(FolderWithCounts):
    """目录列表项，只有根目录列表附活跃子树文件数。"""

    subtree_file_count: Annotated[int, Field(ge=0)] | None = Field(
        default=None,
        description="仅根目录列表返回；统计根目录及其活跃子树中的活跃且可见文件，统计不可用时为 null",
    )


class FolderPage(BaseModel):
    """指定父目录下的一页直接子节点。"""

    items: list[FolderListItem]
    next_offset: int | None


class CreateFolder(BaseModel):
    """新建根目录或同分类的子目录。"""

    model_config = ConfigDict(extra="forbid")
    parent_id: UUID | None = None
    kind: Kind
    name: Name


class UpdateFolder(BaseModel):
    """省略字段保留原值，显式空父节点表示移至根目录。"""

    model_config = ConfigDict(extra="forbid")
    expected_version: Annotated[int, Field(strict=True, ge=1, le=2**63 - 1)]
    parent_id: UUID | None = None
    name: Name | None = None
    archived: Annotated[bool, Field(strict=True)] | None = None

    @model_validator(mode="after")
    def validate_changes(self) -> "UpdateFolder":
        """拒绝空变更以及名称或归档状态的显式空值。"""
        changed = self.model_fields_set - {"expected_version"}
        if not changed or any(key in changed and getattr(self, key) is None for key in ("name", "archived")):
            raise ValueError("至少指定一项有效变更")
        return self
