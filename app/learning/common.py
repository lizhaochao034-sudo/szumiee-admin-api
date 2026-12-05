"""课程与路线共用的分页和输入约束。"""

from typing import Annotated, Generic, Literal, TypeVar

from fastapi import Query
from pydantic import AfterValidator, BaseModel, StringConstraints
from sqlalchemy import text
from sqlalchemy.engine import Connection


# 达到偏移量上限后不再发放下一页游标。
MAX_OFFSET = 1_000_000
Offset = Annotated[int, Query(ge=0, le=MAX_OFFSET)]
Limit = Annotated[int, Query(ge=1, le=100)]
T = TypeVar("T", bound=BaseModel)


class Page(BaseModel, Generic[T]):
    items: list[T]
    next_offset: int | None


def reject_invalid_text(value: str) -> str:
    """检查文本能否写入 PostgreSQL。

    Args:
        value: 待校验的文本。

    Returns:
        通过校验的原文本。

    Raises:
        ValueError: 文本含空字符，或含有无法编码为 UTF-8 的字符。
    """
    if "\x00" in value:
        raise ValueError("文本不能包含空字符")
    value.encode("utf-8")
    return value


Name = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120), AfterValidator(reject_invalid_text)
]
Description = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=2000), AfterValidator(reject_invalid_text)
]
Level = Literal["初阶", "中阶", "高阶"]


def page(connection: Connection, query: str, model: type[T], offset: int, limit: int) -> Page[T]:
    """多读一行以判断是否还能继续翻页。

    Args:
        connection: 调用方已开启事务的连接。
        query: 带稳定排序且尚未分页的内部查询。
        model: 用于校验查询行的模型。
        offset: 跳过的行数。
        limit: 本页最多返回的行数。

    Returns:
        经过验证的本页数据。下一页不存在或偏移量超过上限时，next_offset 为 None。

    Raises:
        SQLAlchemyError: 查询失败。
        ValidationError: 记录不符合响应模型。
    """
    rows = connection.execute(
        text(query + " LIMIT :fetch_count OFFSET :offset"),
        {"fetch_count": limit + 1, "offset": offset},
    ).mappings().all()
    next_offset = offset + limit
    return Page[model](
        items=[model.model_validate(row) for row in rows[:limit]],
        next_offset=next_offset if len(rows) > limit and next_offset <= MAX_OFFSET else None,
    )
