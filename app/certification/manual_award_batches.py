"""预览并原子登记多位学员的人工授级。"""

import json
from collections import Counter
from collections.abc import Iterator
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints, ValidationError, ValidationInfo, field_validator
from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.auth.dependencies import Admin, check_origin
from app.auth.http import AuthRoute
from app.auth.schemas import Identity
from app.certification.issuance import LEVELS
from app.certification.issuer_artifacts import verify_certificate
from app.certification.manual_awards import _award_connection
from app.certification.schemas import Level
from app.learning.common import reject_invalid_text
from app.notifications.shared import SafeID

MAX_BATCH_SIZE = 50
ACTIVE_TRAINING_LABELS = ('训练中', '培训中', '正在培训')


def _row_error(account_id: str, error: HTTPException) -> HTTPException:
    return HTTPException(
        error.status_code,
        {'account_id': account_id, 'message': error.detail},
        headers=error.headers,
    )


class BatchItem(BaseModel):
    """一位学员及该学员专用的受管证书编号。"""

    model_config = ConfigDict(extra='forbid')
    account_id: SafeID
    certificate_id: UUID | None

    @field_validator('certificate_id', mode='wrap')
    @classmethod
    def validate_certificate_id(cls, value, handler, info: ValidationInfo):
        """在格式错误中定位学员，同时沿用 UUID 请求契约。"""
        try:
            return handler(value)
        except ValidationError:
            if account_id := info.data.get('account_id'):
                raise _row_error(account_id, HTTPException(422, '证书 UUID 格式无效')) from None
            raise


class BatchPreviewRequest(BaseModel):
    """批量授级预览参数，幂等键仅在提交时生效。"""

    model_config = ConfigDict(extra='forbid')
    level: Level
    evidence: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000),
                        AfterValidator(reject_invalid_text)]
    items: Annotated[list[BatchItem], Field(min_length=1, max_length=MAX_BATCH_SIZE)]
    idempotency_key: UUID | None = None


class BatchSubmitRequest(BatchPreviewRequest):
    """正式批次必须携带幂等键。"""

    idempotency_key: UUID


class BatchEligibility(BaseModel):
    """学生当前的授级资格及失败原因。"""

    account_id: str
    eligible: bool
    message: str | None


class BatchPreview(BaseModel):
    """按输入顺序返回逐学员检查结果。"""

    items: list[BatchEligibility]


class BatchAwardReceipt(BaseModel):
    """一项已登记的人工授级及操作者快照。"""

    account_id: str
    certificate_id: UUID
    level: Level
    status: Literal['passed'] = 'passed'
    operator_id: str
    operator_name: str
    awarded_at_ms: int


class BatchReceipt(BaseModel):
    """按输入顺序返回持久化回执，供重试原样重放。"""

    items: list[BatchAwardReceipt]


def _check_item(connection: Connection, item: BatchItem, level: Level, *, submit: bool) -> tuple[str, str]:
    values = {'account_id': item.account_id}
    member = connection.execute(text('''
        SELECT (personal).engineer_level AS current_level,
               to_jsonb(personal)->>'training_status' AS training_status
          FROM zg.account WHERE account_id = :account_id
    '''), values).one_or_none()
    if member is None:
        raise HTTPException(404, '学员不存在')
    if member.training_status not in ACTIVE_TRAINING_LABELS:
        raise HTTPException(409, '该学员不在训')
    # 锁住一条仍有效的任期，避免提交时并发结束全部任期。
    term_lock = 'FOR SHARE' if submit else ''
    active = connection.scalar(text(f'''
        SELECT 1 FROM zg.account_term WHERE account_id = :account_id
           AND kind = 'student' AND ended_at IS NULL LIMIT 1 {term_lock}
    '''), values)
    if active is None:
        raise HTTPException(409, '该成员没有有效学员任期')
    passed = connection.scalars(text('''
        SELECT DISTINCT level FROM zg.certification WHERE student_id = :account_id AND status = 'passed'
    '''), values).all()
    if member.current_level == level or level in passed:
        raise HTTPException(409, '该学员已获得所选等级')
    if item.certificate_id is None:
        raise HTTPException(422, '请输入该学员的证书 UUID')
    cert_url = verify_certificate(item.certificate_id, account_id=item.account_id, level=level)
    used = connection.scalar(text('''
        SELECT EXISTS (SELECT 1 FROM zg.certification WHERE certification_id = :certificate_id OR cert_url = :cert_url)
    '''), {'certificate_id': str(item.certificate_id), 'cert_url': cert_url})
    if used:
        raise HTTPException(409, '证书编号已使用')
    known_levels = (*passed, member.current_level, level)
    highest = next(candidate for candidate in reversed(LEVELS) if candidate in known_levels)
    return cert_url, highest


def _validate_items(connection: Connection, body: BatchPreviewRequest, *, submit: bool
                    ) -> Iterator[tuple[BatchItem, str | None, str | None, str | None]]:
    accounts = Counter(item.account_id for item in body.items)
    certificates = Counter(item.certificate_id for item in body.items)
    for item in body.items:
        try:
            if accounts[item.account_id] > 1:
                raise HTTPException(422, '批次中学员重复')
            if item.certificate_id is not None and certificates[item.certificate_id] > 1:
                raise HTTPException(422, '批次中证书编号重复')
            cert_url, highest = _check_item(connection, item, body.level, submit=submit)
        except HTTPException as error:
            if submit or error.status_code >= 500:
                raise _row_error(item.account_id, error) from None
            yield item, None, None, error.detail
        else:
            yield item, cert_url, highest, None


def _write_item(connection: Connection, values: dict) -> BatchAwardReceipt:
    inserted = connection.scalar(text('''
        INSERT INTO zg.certification (certification_id, student_id, level, admin_id, admin_name,
                                       admin_at, cert_url, status)
        VALUES (:certificate_id, :account_id, :level, :operator_id, :operator_name, :awarded_at_ms, :cert_url, 'passed')
        ON CONFLICT (certification_id) DO NOTHING RETURNING certification_id
    '''), values)
    if inserted is None:
        raise HTTPException(409, '证书编号已使用')
    updated = connection.execute(text('''
        UPDATE zg.account a SET personal.engineer_level = :highest_level,
            achievements.certifications = array_append(
                COALESCE((a.achievements).certifications, ARRAY[]::zg.acct_certification_ref[]),
                ROW(:certificate_id, :level, true, to_timestamp(:awarded_at_ms / 1000.0),
                    :operator_name, :cert_url)::zg.acct_certification_ref)
         WHERE a.account_id = :account_id
    '''), values)
    if updated.rowcount != 1:
        raise HTTPException(409, '学员档案未更新')
    connection.execute(text('''
        INSERT INTO zg.admin_manual_certification_award_batch_item
            (operator_id, idempotency_key, position, account_id, certificate_id)
        VALUES (:operator_id, CAST(:idempotency_key AS uuid), :position, :account_id, :certificate_id)
    '''), values)
    return BatchAwardReceipt.model_validate(values)


def _register_batch(connection: Connection, admin: Identity, body: BatchSubmitRequest) -> BatchReceipt:
    values = {
        'operator_id': admin.id,
        'operator_name': admin.name,
        'idempotency_key': str(body.idempotency_key),
        'level': body.level,
        'evidence': body.evidence,
    }
    scope = json.dumps([admin.id, str(body.idempotency_key)], ensure_ascii=True)
    connection.execute(text('SELECT pg_advisory_xact_lock(hashtextextended(:scope, 3435))'), {'scope': scope})
    previous = connection.execute(text('''
        SELECT b.operator_id, b.operator_name, b.level, b.evidence, b.awarded_at_ms, i.account_id, i.certificate_id
          FROM zg.admin_manual_certification_award_batch b
          JOIN zg.admin_manual_certification_award_batch_item i USING (operator_id, idempotency_key)
         WHERE b.operator_id = :operator_id AND b.idempotency_key = CAST(:idempotency_key AS uuid)
         ORDER BY i.position
    '''), values).mappings().all()
    if previous:
        submitted = [(item.account_id, str(item.certificate_id)) for item in body.items]
        saved = [(row['account_id'], row['certificate_id']) for row in previous]
        if previous[0]['level'] != body.level or previous[0]['evidence'] != body.evidence or submitted != saved:
            raise HTTPException(409, '幂等键已用于其他批量授级请求')
        return BatchReceipt(items=[BatchAwardReceipt.model_validate(row) for row in previous])

    # 同一学员与单笔授级、普通签发串行；多学员固定加锁顺序。
    connection.execute(text('''
        SELECT account_id FROM zg.account WHERE account_id = ANY(CAST(:account_ids AS text[]))
         ORDER BY account_id COLLATE "C" FOR NO KEY UPDATE
    '''), {'account_ids': [item.account_id for item in body.items]})
    checked = list(_validate_items(connection, body, submit=True))
    values['awarded_at_ms'] = connection.scalar(text('''
        SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint
    '''))
    connection.execute(text('''
        INSERT INTO zg.admin_manual_certification_award_batch
            (operator_id, idempotency_key, level, evidence, operator_name, awarded_at_ms)
        VALUES (:operator_id, CAST(:idempotency_key AS uuid), :level, :evidence, :operator_name, :awarded_at_ms)
    '''), values)
    receipts = []
    # 证书主键也按固定顺序写入，避免多个批次争用相同证书编号时形成死锁。
    for position, (item, cert_url, highest, _) in sorted(
        enumerate(checked), key=lambda entry: str(entry[1][0].certificate_id),
    ):
        try:
            receipts.append((position, _write_item(connection, values | {
                'position': position,
                'account_id': item.account_id,
                'certificate_id': str(item.certificate_id),
                'cert_url': cert_url,
                'highest_level': highest,
            })))
        except HTTPException as error:
            raise _row_error(item.account_id, error) from None
    return BatchReceipt(items=[receipt for _, receipt in sorted(receipts)])


router = APIRouter(route_class=AuthRoute, dependencies=[Depends(check_origin)])


# 批次路由的 OpenAPI 响应元数据，错误处理仍由 AuthRoute 执行。
_DETAIL_STRING = {'type': 'string'}
_DETAIL_ROW = {
    'type': 'object',
    'required': ['account_id', 'message'],
    'properties': {'account_id': {'type': 'string'}, 'message': {'type': 'string'}},
}
_DETAIL_STRING_OR_ROW = {'oneOf': [_DETAIL_STRING, _DETAIL_ROW]}


def _error_response(description: str, detail: dict) -> dict:
    """声明 AuthRoute 返回的 detail 结构，仅用于 OpenAPI。"""
    return {
        'description': description,
        'content': {'application/json': {'schema': {
            'type': 'object',
            'required': ['detail'],
            'properties': {'detail': detail},
        }}},
    }


_UNAVAILABLE_RESPONSE = _error_response(
    '认证、人工授级配置或写库暂不可用时为字符串；逐人检查时证书目录、清单或文件不可用为学员错误对象。',
    _DETAIL_STRING_OR_ROW,
) | {'headers': {'X-Request-ID': {
    'description': '供诊断日志关联的请求编号。',
    'schema': {'type': 'string'},
}}}


@router.post('/manual-awards/batch/preview', summary='预览批量人工授级', responses={
    401: {'description': '请先登录'},
    403: {'description': '来源或共享后台身份不符合要求'},
    422: _error_response(
        '请求格式无效时为字符串（如预览提供非法幂等键）；可定位学员的证书 UUID 格式错误为学员错误对象。',
        _DETAIL_STRING_OR_ROW,
    ),
    503: _UNAVAILABLE_RESPONSE,
})
def preview_manual_award_batch(request: Request, admin: Admin, body: BatchPreviewRequest) -> BatchPreview:
    """检查学员、有效任期、已授等级及受管证书，全程无写入。"""
    with _award_connection(request, admin) as connection:
        return BatchPreview(items=[
            BatchEligibility(account_id=item.account_id, eligible=message is None, message=message)
            for item, _, _, message in _validate_items(connection, body, submit=False)
        ])


@router.post('/manual-awards/batch', summary='提交批量人工授级', status_code=201, responses={
    401: {'description': '请先登录'},
    403: {'description': '来源或共享后台身份不符合要求'},
    404: {'description': '学员不存在'},
    409: _error_response(
        '同一操作者同键异参为字符串；学员状态、证书或档案更新冲突为学员错误对象。',
        _DETAIL_STRING_OR_ROW,
    ),
    413: {'description': '证书文件超过大小限制'},
    422: _error_response(
        '请求格式无效时为字符串；重复学员或证书、缺证书或可定位学员的证书 UUID 格式错误为学员错误对象。',
        _DETAIL_STRING_OR_ROW,
    ),
    503: _UNAVAILABLE_RESPONSE,
})
def create_manual_award_batch(request: Request, admin: Admin, body: BatchSubmitRequest) -> BatchReceipt:
    """重新检查全部学员，再原子提交授级与审计。"""
    with _award_connection(request, admin) as connection:
        return _register_batch(connection, admin, body)
