"""在本端认证库保存管理员与成员绑定及撤任状态。"""

import sqlalchemy as sa
from alembic import op

revision = "0004_admin_appointments"
down_revision = "0003_admin_profile"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """添加身份绑定、撤任状态与独立写角色的列级授权。"""
    table = "admin_account"
    schema = "admin_auth"
    op.add_column(table, sa.Column("member_account_id", sa.String(256)), schema=schema)
    op.add_column(table, sa.Column("disabled_at", sa.DateTime(timezone=True)), schema=schema)
    op.create_unique_constraint("uq_admin_account_member", table, ["member_account_id"], schema=schema)
    op.create_check_constraint("ck_admin_account_disabled_session", table,
                               "disabled_at IS NULL OR session_id IS NULL", schema=schema)
    # 写角色由部署方预建。未配置写入的环境仍可升级认证库。
    op.execute("""
        DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'admin_appointment_writer') THEN
                GRANT USAGE ON SCHEMA admin_auth TO admin_appointment_writer;
                GRANT SELECT (admin_account_id, account, name, role, member_account_id, disabled_at, session_id),
                      INSERT (admin_account_id, account, name, role, member_account_id, password_hash),
                      UPDATE (disabled_at, session_id)
                  ON admin_auth.admin_account TO admin_appointment_writer;
            END IF;
        END $$
    """)


def downgrade() -> None:
    """只在没有任命和撤任数据时允许回退，防止旧版接受停用账号。"""
    op.execute("""
        LOCK TABLE admin_auth.admin_account IN ACCESS EXCLUSIVE MODE;
        DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM admin_auth.admin_account
                       WHERE member_account_id IS NOT NULL OR disabled_at IS NOT NULL) THEN
                RAISE EXCEPTION '后台账号存在任命或撤任记录，不能回退认证迁移';
            END IF;
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'admin_appointment_writer') THEN
                REVOKE SELECT (admin_account_id, account, name, role, member_account_id, disabled_at, session_id),
                       INSERT (admin_account_id, account, name, role, member_account_id, password_hash),
                       UPDATE (disabled_at, session_id)
                  ON admin_auth.admin_account FROM admin_appointment_writer;
            END IF;
        END $$
    """)
    op.drop_constraint("ck_admin_account_disabled_session", "admin_account", schema="admin_auth", type_="check")
    op.drop_constraint("uq_admin_account_member", "admin_account", schema="admin_auth", type_="unique")
    op.drop_column("admin_account", "disabled_at", schema="admin_auth")
    op.drop_column("admin_account", "member_account_id", schema="admin_auth")
