"""注册认证工作台及证书目录的管理员查询入口。"""

from typing import Annotated

from fastapi import APIRouter, HTTPException, Path, Query, Request
from pydantic import AfterValidator

from app.auth.dependencies import Admin
from app.auth.http import AuthRoute
from app.certification import repository
from app.certification.manual_award_batches import router as batch_awards_router
from app.certification.schemas import ApplicationDetail, ApplicationPage, ApplicationQuery, Certificate, CertificateQuery
from app.learning.common import Page, reject_invalid_text
from app.learning.dependencies import learning_connection

router = APIRouter(prefix="/api/auth/certification", tags=["certification"], route_class=AuthRoute,
                   responses={503: {"description": "共享认证数据暂不可用"}})

router.include_router(batch_awards_router)


@router.get("/applications", summary="查询工程师认证申请")
def get_applications(request: Request, admin: Admin,
                     query: Annotated[ApplicationQuery, Query()]) -> ApplicationPage:
    """读取认证审核工作台的筛选结果。

    Args:
        request: 提供共享库配置的 HTTP 请求。
        admin: 已通过管理会话验证的管理员。
        query: 申请筛选和分页条件。

    Returns:
        申请列表及筛选后的总数。
    """
    with learning_connection(request, admin) as connection:
        return repository.read_applications(connection, query)


@router.get("/applications/{application_id:path}", summary="读取认证申请详情",
            responses={404: {"description": "认证申请不存在"}})
def get_application(request: Request, admin: Admin,
                    application_id: Annotated[str, Path(min_length=1, max_length=256),
                                              AfterValidator(reject_invalid_text)]) -> ApplicationDetail:
    """查询申请当前状态及已保存的审核摘要。

    Args:
        request: 提供共享库配置的 HTTP 请求。
        admin: 已通过管理会话验证的管理员。
        application_id: 认证记录的业务主键。

    Returns:
        申请详情及材料关联的可用状态。

    Raises:
        HTTPException: 申请不存在时返回 404。
    """
    with learning_connection(request, admin) as connection:
        detail = repository.read_application(connection, application_id)
    if detail is None:
        raise HTTPException(status_code=404, detail="认证申请不存在")
    return detail


@router.get("/certificates", summary="查询已颁证书目录")
def get_certificates(request: Request, admin: Admin,
                     query: Annotated[CertificateQuery, Query()]) -> Page[Certificate]:
    """读取当前正式证书的元数据。

    Args:
        request: 提供共享库配置的 HTTP 请求。
        admin: 已通过管理会话验证的管理员。
        query: 证书筛选和分页条件。

    Returns:
        已颁发证书的分页结果。
    """
    with learning_connection(request, admin) as connection:
        return repository.read_certificates(connection, query)
