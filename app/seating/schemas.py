"""定义座位管理 API 模型。"""
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

Id = Annotated[str, StringConstraints(min_length=1, max_length=256, pattern=r"^[^\x00]+$")]
Coord = Annotated[int, Field(strict=True, ge=1, le=40)]


class Input(BaseModel):
    """拒绝未定义的请求字段。"""

    model_config = ConfigDict(extra="forbid")


class Classroom(BaseModel):
    """单个教室及布局配置状态。"""

    classroom_id: str
    name: str
    has_layout: bool


class Classrooms(BaseModel):
    """教室列表。"""

    items: list[Classroom]


class CampYears(BaseModel):
    """实际参营年度，从新到旧。"""

    years: list[int]


class CampSchools(BaseModel):
    """所选年度的院校，空值表示未填写。"""

    schools: list[str | None]


class WorkbookSheets(BaseModel):
    """工作簿支持导入的工作表名称。"""

    sheets: list[str]


class Member(BaseModel):
    """参营成员摘要。"""

    account_id: str
    username: str
    name: str
    school: str | None


class CellDraft(BaseModel):
    """预览中的布局格。"""

    row_no: int
    col_no: int
    cell_type: Literal["seat", "podium", "door", "window", "front_door", "back_door", "blocked"]
    seat_no: str | None
    is_active: bool | None


class Cell(CellDraft):
    """已保存的布局格及稳定标识。"""

    cell_id: str


class OccupiedCell(Cell):
    """附带所查年度分配的布局格。"""

    assignment: Member | None


class Layout(BaseModel):
    """教室座位图及所查年度占用统计。"""

    classroom_id: str
    name: str
    cells: list[OccupiedCell]
    seat_count: int
    assigned_count: int
    layout_revision: int | None


class Seat(BaseModel):
    """已分配座位的教室和座号。"""

    classroom_id: str
    classroom_name: str
    seat_id: str
    seat_no: str


class SeatResult(BaseModel):
    """成员座位或未排座状态。"""

    seat_assignment: Seat | None


class Candidate(Member, SeatResult):
    """候选成员及当前座位。"""


class Candidates(BaseModel):
    """按固定顺序返回的候选成员分页。"""

    items: list[Candidate]
    next_offset: int | None


class Assign(Input):
    """带两个预期状态的分配或换座请求。"""

    seat_id: Id
    expected_current_seat_id: Id | None
    expected_target_account_id: Id | None


class Change(SeatResult):
    """一次操作影响的成员及新座位。"""

    account_id: str


class Changes(BaseModel):
    """本次提交影响的全体成员。"""

    changes: list[Change]


class Add(Input):
    """在指定坐标新增座位。"""

    operation: Literal["add_seat"]
    row_no: Coord
    col_no: Coord
    is_active: Annotated[bool, Field(strict=True)] = True


class Move(Input):
    """移动座位但保留其标识和座号。"""

    operation: Literal["move_seat"]
    cell_id: Id
    row_no: Coord
    col_no: Coord


class SetActive(Input):
    """启用或停用已保存的座位。"""

    operation: Literal["set_seat_active"]
    cell_id: Id
    is_active: Annotated[bool, Field(strict=True)]


class EditLayout(Input):
    """按预期版本应用一批布局修改。"""

    expected_layout_revision: Annotated[int, Field(strict=True, ge=1, le=2**63-1)]
    changes: list[Annotated[Add | Move | SetActive, Field(discriminator="operation")]] = Field(
        min_length=1, max_length=1600)


class EditedLayout(BaseModel):
    """修改后的布局及版本。"""

    classroom_id: str
    cells: list[Cell]
    layout_revision: int


class ImportIssue(BaseModel):
    """工作表或指定单元格的错误。"""

    cell: str | None
    message: str


class Preview(BaseModel):
    """布局导入预览，含有效时生成的确认标识。"""

    cells: list[CellDraft]
    seat_count: int
    errors: list[ImportIssue]
    preview_id: UUID | None


class Confirm(Input):
    """确认由当前管理员创建的导入预览。"""

    preview_id: UUID


class ImportedLayout(BaseModel):
    """已导入的教室和座位数。"""

    classroom_id: str
    seat_count: int
