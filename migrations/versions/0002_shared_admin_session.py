"""为共享管理员在本端保存独立会话。"""

import sqlalchemy as sa
from alembic import op

revision = "0002_shared_admin_session"
down_revision = "0001_admin_account"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """创建会话表并授予认证运行账号所需权限。"""
    op.create_table(
        "shared_admin_session",
        sa.Column("admin_account_id", sa.Text(), primary_key=True),
        sa.Column("session_id", sa.Uuid(), nullable=False),
        sa.Column("credential_tag", sa.LargeBinary(32), nullable=False),
        schema="admin_auth",
    )
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON admin_auth.shared_admin_session TO admin_login")


def downgrade() -> None:
    """移除本端共享管理员会话表。"""
    op.drop_table("shared_admin_session", schema="admin_auth")
