"""学习路线摘要、详情与草稿模型。"""

from datetime import datetime
from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, model_validator

from app.learning.common import Description, Level, Name, reject_invalid_text


class Route(BaseModel):
    route_id: str
    name: str
    description: str | None
    period: str
    status: str
    updated_at: datetime
    course_count: int


class RouteCourse(BaseModel):
    course_id: str
    name: str
    pos: int


class RouteStage(BaseModel):
    stage_id: str
    level: str
    courses: list[RouteCourse]


class RouteDetail(Route):
    stages: list[RouteStage]


class RouteCourseWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    course_id: Annotated[str, StringConstraints(min_length=1, max_length=128), AfterValidator(reject_invalid_text)]
    # 当前写接口只接受空占位，草稿不会建立先修关系。
    prerequisite_id: None = None


class RouteStageWrite(BaseModel):
    model_config = ConfigDict(extra="forbid")
    stage_id: Annotated[str, StringConstraints(min_length=1, max_length=128), AfterValidator(reject_invalid_text)] | None = None
    level: Level
    courses: list[RouteCourseWrite] = Field(default_factory=list, max_length=100)


class RouteDraft(BaseModel):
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
    # 使用上次读取的修改时间检验其他管理员是否已保存新版本。
    expected_updated_at: datetime
