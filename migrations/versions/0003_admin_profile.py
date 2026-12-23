"""保存管理员本人资料，区分本地与共享认证标识。"""

import sqlalchemy as sa
from alembic import op

revision = "0003_admin_profile"
down_revision = "0002_shared_admin_session"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """在本端认证库创建个人资料表并授予运行账号读写权限。"""
    op.create_table(
        "admin_profile",
        sa.Column("auth_mode", sa.Text(), primary_key=True),
        sa.Column("account_id", sa.Text(), primary_key=True),
        sa.Column("name", sa.String(120)),
        sa.Column("contact", sa.String(256)),
        sa.Column("avatar_file_id", sa.Uuid()),
        sa.CheckConstraint("auth_mode IN ('local', 'shared')"),
        schema="admin_auth",
    )
    op.execute("GRANT SELECT, INSERT, UPDATE ON admin_auth.admin_profile TO admin_login")


def downgrade() -> None:
    """移除本端个人资料表。"""
    op.drop_table("admin_profile", schema="admin_auth")
