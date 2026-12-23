"""管理员认证的请求与响应模型。"""

from pydantic import BaseModel, Field, PrivateAttr, SecretStr


class LoginBody(BaseModel):
    """接受登录名和原始密码。"""

    account: str = Field(max_length=128)
    password: SecretStr = Field(max_length=1024)


class Identity(BaseModel):
    """返回页面需要的最小账号信息。"""

    id: str
    name: str
    role: str
    _login_version: int = PrivateAttr(default=0)
    _shared_session: bool = PrivateAttr(default=False)

    @property
    def business_admin(self) -> bool:
        """仅共享认证的普通管理员与超级管理员享有同等业务权限。"""
        return self.role == "super_admin" or (self._shared_session and self.role == "admin")
