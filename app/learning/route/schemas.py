"""学习路线摘要、详情与草稿模型。"""

from datetime import datetime
from typing import Annotated
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, model_validator

from app.learning.common import Description, Level, Name, reject_invalid_text


class Route(BaseModel):
    """返回路线摘要、状态、修改时间和课程数。"""

    route_id: str
    name: str
    description: str | None
    period: str
    status: str
    updated_at: datetime
    course_count: int


class RouteCourse(BaseModel):
    """返回路线当前配置中的课程及其在阶段内的位置。"""

    course_id: str
    name: str
    pos: int
    course_version_id: UUID | None = None
    course_version_number: int | None = None


class RouteStage(BaseModel):
    """返回路线当前配置中的阶段等级及课程列表。"""

    stage_id: str
    level: str
    courses: list[RouteCourse]


class RouteDetail(Route):
    """在路线摘要基础上返回当前配置的阶段与课程。"""

    stages: list[RouteStage]


class ReleasedRouteCourse(BaseModel):
    """路线快照中的课程名称和发布时绑定的课程版本。"""

    course_id: str
    name: str
    course_version_id: str | None = None


class ReleasedRouteStage(BaseModel):
    """返回发布快照中的阶段名称和有序课程列表。"""

    name: str
    courses: list[ReleasedRouteCourse]


class RouteSnapshot(BaseModel):
    """返回发布时保存的路线名称、说明和阶段配置。"""

    name: str
    description: str
    stages: list[ReleasedRouteStage]


class RouteRelease(BaseModel):
    """返回指定路线的发布快照、发布时间及对应草稿时间。"""

    route_id: str
    published_at: datetime
    published_updated_at: datetime
    snapshot: RouteSnapshot


class RouteCourseWrite(BaseModel):
    """指定草稿阶段中的课程，先修课程字段仅接受空值。"""

    model_config = ConfigDict(extra="forbid")
    course_id: Annotated[str, StringConstraints(min_length=1, max_length=128), AfterValidator(reject_invalid_text)]
    # 当前写接口只接受空占位，草稿不会建立先修关系。
    prerequisite_id: None = None
    course_version_id: UUID | None = None


class RouteStageWrite(BaseModel):
    """提交草稿的阶段标识、等级及有序课程列表。"""

    model_config = ConfigDict(extra="forbid")
    stage_id: Annotated[str, StringConstraints(min_length=1, max_length=128), AfterValidator(reject_invalid_text)] | None = None
    level: Level
    courses: list[RouteCourseWrite] = Field(default_factory=list, max_length=100)


class RouteDraft(BaseModel):
    """提交路线基础信息及不重复的阶段与课程配置。"""

    model_config = ConfigDict(extra="forbid")
    name: Name
    description: Description | None = None
    period: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64),
                      AfterValidator(reject_invalid_text)]
    stages: list[RouteStageWrite] = Field(default_factory=list, max_length=3)

    @model_validator(mode="after")
    def unique_stages_and_courses(self) -> "RouteDraft":
        """校验路线内的阶段等级、显式标识和课程互不重复。

        Args:
            self: 字段校验后的草稿。

        Returns:
            通过跨字段检查的当前草稿。

        Raises:
            ValueError: 阶段等级、阶段标识或路线内课程重复。
        """
        levels = [stage.level for stage in self.stages]
        courses = [course.course_id for stage in self.stages for course in stage.courses]
        stage_ids = [stage.stage_id for stage in self.stages if stage.stage_id is not None]
        if len(set(levels)) != len(levels) or len(set(courses)) != len(courses) or len(set(stage_ids)) != len(stage_ids):
            raise ValueError("路线阶段或课程重复")
        return self


class RouteDraftUpdate(RouteDraft):
    """提交路线草稿及预期修改时间，用于检测并发更新。"""

    # 使用上次读取的修改时间检验其他管理员是否已保存新版本。
    expected_updated_at: datetime
