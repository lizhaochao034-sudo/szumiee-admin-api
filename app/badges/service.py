"""徽章定义维护与批量颁发的业务编排。"""

from uuid import uuid4

from fastapi import HTTPException, Request
from sqlalchemy.engine import Connection

from app.auth.schemas import Identity
from app.badges import repository
from app.badges.icons import read_icon, select_icon, store_icon
from app.badges.schemas import (
    Award, AwardBody, AwardHistoryItem, AwardQuery, AwardResult, Badge, BadgeListing, BadgeQuery, CreateBadge,
    PatchBadge,
)
from app.learning.common import Page
from app.learning.dependencies import learning_connection
from app.notifications.shared import claim_request, fingerprint, finish_request, now_ms, write_connection


def list_badges(request: Request, admin: Identity, query: BadgeQuery) -> BadgeListing:
    """读取徽章定义页，兼容尚未安装后台扩展的业务库。"""
    with learning_connection(request, admin) as connection:
        return repository.page_badges(connection, query)


def load_badge(connection: Connection, badge_id: str) -> Badge:
    """锁定徽章实体，串行处理定义修改和颁发。"""
    badge = repository.read_badge(connection, badge_id, lock=True)
    if badge is None:
        raise HTTPException(404, "徽章不存在")
    return badge


def create_badge(request: Request, admin: Identity, body: CreateBadge) -> Badge:
    """将定义和初始维护状态写入同一个事务。"""
    badge_id = "badge_" + uuid4().hex
    image_url = str(body.image_url) if body.image_url else f"/api/auth/badges/{badge_id}/icon"
    badge = Badge(badge_id=badge_id, name=body.name, type=body.type, intro=body.intro,
                  image_url=image_url, icon_file_id=body.icon_file_id, status="active", version=1)
    with write_connection(request, admin, "badge") as (connection, _):
        if body.icon_file_id is not None:
            badge.icon_content_version = select_icon(connection, request, admin, body.icon_file_id)
        repository.insert_badge(connection, badge)
        if badge.icon_file_id is not None:
            store_icon(connection, badge_id, badge.icon_file_id, badge.icon_content_version)
        repository.save_badge_meta(connection, badge)
    return badge


def patch_badge(request: Request, admin: Identity, badge_id: str, body: PatchBadge) -> Badge:
    """校验预期版本后编辑元数据或停用，不删除既有颁发。"""
    with write_connection(request, admin, "badge") as (connection, _):
        prior = load_badge(connection, badge_id)
        if prior.version != body.expected_version:
            raise HTTPException(409, "徽章版本已变更，请刷新后重试")
        changes = body.model_dump(exclude_unset=True, exclude={"expected_version"})
        if body.icon_file_id is not None:
            version = select_icon(connection, request, admin, body.icon_file_id)
            store_icon(connection, badge_id, body.icon_file_id, version)
            changes.update(icon_content_version=version, image_url=f"/api/auth/badges/{badge_id}/icon")
        elif body.image_url is not None:
            if prior.icon_file_id is not None:
                store_icon(connection, badge_id, None, None)
            changes.update(image_url=str(body.image_url), icon_file_id=None, icon_content_version=None)
        badge = prior.model_copy(update={**changes, "version": prior.version + 1})
        if changes.keys() - {"status"}:
            repository.update_badge(connection, badge)
        repository.save_badge_meta(connection, badge)
    return badge


def read_badge_icon(request: Request, admin: Identity, badge_id: str) -> tuple[str, bytes]:
    """读取管理员可见徽章的固定光栅图标内容。"""
    with learning_connection(request, admin) as connection:
        return read_icon(connection, badge_id)


def create_awards(request: Request, admin: Identity, badge_id: str, body: AwardBody) -> AwardResult:
    """批量创建颁发流水、账号索引和后台依据，保留已颁事实。"""
    owners = sorted(set(body.account_ids))
    digest = fingerprint({"badge_id": badge_id, "account_ids": owners, "reason": body.reason})
    with write_connection(request, admin, "badge") as (connection, operator):
        original = claim_request(connection, "badge", operator, body.idempotency_key, digest)
        if original is not None:
            return AwardResult.model_validate(original)
        badge = load_badge(connection, badge_id)
        if badge.status == "disabled":
            raise HTTPException(409, "徽章已停用")
        available = repository.lock_member_accounts(connection, owners)
        if set(available) != set(owners):
            raise HTTPException(422, "包含不在成员目录中的账号")
        result = AwardResult(created=[], already_awarded=[])
        awarded_at = now_ms()
        for owner in owners:
            params = {"badge_award_id": "award_" + uuid4().hex, "badge_id": badge_id, "owner_id": owner,
                      "operator_id": operator, "awarded_at": awarded_at, "reason": body.reason}
            if repository.insert_award(connection, params) is None:
                result.already_awarded.append(repository.read_award(connection, badge_id, owner))
                continue
            repository.append_achievement(connection, params)
            repository.insert_award_reason(connection, params)
            result.created.append(Award.model_validate(params))
        finish_request(connection, "badge", operator, body.idempotency_key, result)
    return result


def awarded_owners(request: Request, admin: Identity, badge_id: str, account_ids: list[str]) -> list[str]:
    """在本次候选成员中返回已有该徽章的账号标识。"""
    with learning_connection(request, admin) as connection:
        return repository.list_awarded_owners(connection, badge_id, account_ids)


def list_awards(request: Request, admin: Identity, query: AwardQuery) -> Page[AwardHistoryItem]:
    """按现有颁发事实回读，不根据定义停用状态隐藏历史。"""
    with learning_connection(request, admin) as connection:
        return repository.page_awards(connection, query)
