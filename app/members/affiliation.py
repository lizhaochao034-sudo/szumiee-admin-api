"""成员目录、路线名单和学习情况共用的归属字段，账号表别名为 a。"""
from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.engine import Connection


def require_camp(connection: Connection, year: int) -> None:
    """与座位管理的期次来源保持一致。"""
    if not connection.scalar(text("SELECT EXISTS(SELECT 1 FROM zg.account WHERE :year = ANY(camp_periods))"),
                             {"year": year}):
        raise HTTPException(422, "训练营期次不存在，请重新选择")


DEPARTMENT = """COALESCE(NULLIF(m.department, ''), (SELECT max(y)::text || ' 年训练营'
        FROM unnest(a.camp_periods) y))"""
CAMP_DEPARTMENTS = """ARRAY(SELECT DISTINCT y::text || ' 年训练营' FROM unnest(a.camp_periods) y
          WHERE y IS NOT NULL ORDER BY 1 DESC)"""
IDENTITIES = """ARRAY(SELECT t.kind::text FROM zg.account_term t
          WHERE t.account_id = a.account_id AND t.ended_at IS NULL
          UNION SELECT 'camp_leader' WHERE EXISTS (
              SELECT FROM zg.admin_camp_group g WHERE g.leader_account_id = a.account_id)
          ORDER BY 1)"""
