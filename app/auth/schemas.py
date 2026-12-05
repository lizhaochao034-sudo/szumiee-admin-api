"""管理员认证的请求与响应模型。"""

from pydantic import BaseModel, Field, SecretStr


class LoginBody(BaseModel):
    """接受登录名和原始密码。"""

    account: str = Field(max_length=128)
    password: SecretStr = Field(max_length=1024)


class Identity(BaseModel):
    """返回页面需要的最小账号信息。"""

    id: str
    name: str
    role: str
