"""使用显式候选规则和真实学员档案试算路线匹配。"""

from fastapi import APIRouter, HTTPException, Request
from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.auth.dependencies import Admin
from app.auth.http import AuthRoute
from app.learning import PREFIX
from app.learning.dependencies import learning_connection
from app.learning.route_match import MatchCandidate, MatchResult, Preview, PreviewRequest

router = APIRouter(prefix=PREFIX, tags=["learning"], route_class=AuthRoute)


def _match(student_id: str, school: str | None, candidates: list[MatchCandidate]) -> MatchResult:
    """根据当前学校和排除名单为一个学员计算匹配。

    Args:
        student_id: 学员业务账号。
        school: 成员档案当前学校。
        candidates: 请求指定的全部候选规则。

    Returns:
        学校条件的全部命中项及决策结果。
    """
    eligible = [item for item in candidates if item.is_default or school in item.schools]
    allowed = [item for item in eligible if student_id not in item.excluded_student_ids]
    matches = sorted((item for item in allowed if not item.is_default), key=lambda item: (-item.priority, item.key))
    if matches:
        keys = [item.key for item in matches]
        if len(matches) > 1 and matches[0].priority == matches[1].priority:
            return MatchResult(student_id=student_id, result="manual_review", matching_keys=keys)
        return MatchResult(student_id=student_id, result="matched", selected_key=keys[0], matching_keys=keys)
    default = next((item for item in allowed if item.is_default), None)
    if default:
        return MatchResult(student_id=student_id, result="defaulted", selected_key=default.key)
    return MatchResult(student_id=student_id, result="excluded" if eligible else "no_match")


def preview(connection: Connection, body: PreviewRequest) -> Preview:
    """在同一快照内验证已有路线并按实际学员档案试算。

    Args:
        connection: 调用方开启的只读数据库连接。
        body: 学员样本和候选规则。

    Returns:
        与样本顺序一致的逐人结果。

    Raises:
        HTTPException: 候选路线不存在或已归档时返回 404 或 409。
    """
    route_ids = [item.route_id for item in body.candidates if item.route_id is not None]
    if route_ids:
        routes = dict(connection.execute(text("SELECT route_id, status FROM zg.route WHERE route_id = ANY(:ids)"),
                                         {"ids": route_ids}).tuples().all())
        if len(routes) != len(route_ids):
            raise HTTPException(404, "候选路线不存在")
        if "archived" in routes.values():
            raise HTTPException(409, "已归档路线不能参与匹配")
    accounts = {row.account_id: row for row in connection.execute(text("""
        SELECT a.account_id, (a.personal).school AS school,
               EXISTS (SELECT 1 FROM zg.account_term t WHERE t.account_id = a.account_id
                       AND t.kind = 'student' AND t.ended_at IS NULL) AS is_student
        FROM zg.account a WHERE a.account_id = ANY(:ids)
    """), {"ids": body.student_ids})}
    items = []
    for student_id in body.student_ids:
        account = accounts.get(student_id)
        if account is None:
            items.append(MatchResult(student_id=student_id, result="not_found"))
        elif not account.is_student:
            items.append(MatchResult(student_id=student_id, result="not_student"))
        else:
            items.append(_match(student_id, account.school, body.candidates))
    return Preview(items=items)


@router.post("/route-matches/preview", summary="试算学员路线匹配", responses={
    404: {"description": "候选路线不存在"}, 409: {"description": "候选路线已归档"},
    503: {"description": "共享数据暂不可用"},
})
def preview_route_matches(request: Request, admin: Admin, body: PreviewRequest) -> Preview:
    """为管理端表单试算候选规则。

    Args:
        request: 提供共享库配置的请求。
        admin: 已认证的管理端用户。
        body: 学员样本和显式候选条件。

    Returns:
        每个样本的推荐、冲突或未匹配原因。
    """
    with learning_connection(request, admin) as connection:
        return preview(connection, body)
