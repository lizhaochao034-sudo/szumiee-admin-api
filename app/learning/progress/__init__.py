"""保留进度模型的模块限定名，稳定 OpenAPI 中的同名模型引用。"""

from datetime import datetime

from pydantic import BaseModel


class Counts(BaseModel):
    done: int
    count: int

    def percentage(self) -> int | None:
        return (200 * self.done + self.count) // (2 * self.count) if self.count else None


class Badge(BaseModel):
    id: str
    name: str
    imageUrl: str | None
    earnedAt: datetime | None
    description: str | None
