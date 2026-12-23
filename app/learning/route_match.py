"""保留匹配请求与响应模型的原限定名，兼容既有 OpenAPI 引用。"""

from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.learning.route.workflow import Identifier


class MatchCandidate(BaseModel):
    """待试算的路线条件。key 为请求内标识，route_id 可指向已有路线。"""

    model_config = ConfigDict(extra="forbid")
    key: Identifier
    route_id: Identifier | None = None
    schools: set[Identifier] = Field(default_factory=set, max_length=100)
    excluded_student_ids: set[Identifier] = Field(default_factory=set, max_length=500)
    priority: int = Field(ge=0, le=10000)
    is_default: bool = False

    @model_validator(mode="after")
    def check_school_rule(self) -> Self:
        """要求学校规则和显式默认二选一。"""
        if bool(self.schools) == self.is_default:
            raise ValueError("学校规则须提供学校，默认路线不填学校")
        return self


class PreviewRequest(BaseModel):
    """指定学员样本与候选规则。"""

    model_config = ConfigDict(extra="forbid")
    student_ids: list[Identifier] = Field(min_length=1, max_length=500)
    candidates: list[MatchCandidate] = Field(min_length=1, max_length=30)

    @model_validator(mode="after")
    def check_candidates(self) -> Self:
        """校验重复样本、候选编号和默认路线数量。"""
        route_ids = [item.route_id for item in self.candidates if item.route_id is not None]
        if len(set(self.student_ids)) != len(self.student_ids):
            raise ValueError("样本学员不能重复")
        if len({item.key for item in self.candidates}) != len(self.candidates) or len(set(route_ids)) != len(route_ids):
            raise ValueError("候选路线不能重复")
        if sum(item.is_default for item in self.candidates) > 1:
            raise ValueError("只能指定一条默认路线")
        return self


class MatchResult(BaseModel):
    """单个样本的匹配结果、命中候选及所选候选。"""

    student_id: str
    result: Literal["matched", "manual_review", "defaulted", "no_match", "excluded", "not_student", "not_found"]
    selected_key: str | None = None
    matching_keys: list[str] = Field(default_factory=list)


class Preview(BaseModel):
    """试算结果，顺序与输入样本一致。"""

    items: list[MatchResult]
