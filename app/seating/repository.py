"""在 PostgreSQL 事务内查询和维护座位。"""

import json
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import text

from app.seating import schemas as s


_PERSON = """a.account_id, a.username, COALESCE(NULLIF(a.name, ''), a.username) AS name,
    COALESCE(NULLIF(m.school,''), NULLIF(to_jsonb(a.personal)->>'school','')) AS school"""
_PROFILE_JOIN = "LEFT JOIN zg.member_identity m ON m.account_id = a.account_id"
_ASSIGNMENT = """LEFT JOIN zg.seat_assignment sa ON sa.account_id = a.account_id AND sa.camp_year = :year
    LEFT JOIN zg.classroom_layout_cell l ON l.cell_id = sa.seat_id
    LEFT JOIN zg.classroom room ON room.classroom_id = l.classroom_id"""
_SEAT = "l.classroom_id, room.name AS classroom_name, sa.seat_id, l.seat_no"


def query(db, sql, **params):
    """执行参数化 SQL 并提供具名结果。"""
    return db.execute(text(sql), params).mappings()


def conflict(detail):
    """报告需要管理员刷新并重新确认的冲突。"""
    raise HTTPException(409, detail)


def room(db, classroom_id, *, legacy=False, lock=False):
    """查找教室，必要时加锁以协调其他写入方。"""
    revision = "NULL AS layout_revision" if legacy else "layout_revision"
    row = query(db, f"SELECT classroom_id, name, {revision} FROM zg.classroom WHERE classroom_id = :id"
                + (" FOR UPDATE" if lock else ""), id=classroom_id).one_or_none()
    if row is None:
        raise HTTPException(404, "教室不存在")
    return row


def classrooms(db):
    """读取教室列表，旧库中缺失的布局版本视为空。"""
    rows = query(db, """SELECT classroom_id, name, (to_jsonb(c)->>'layout_revision') IS NOT NULL AS has_layout
                 FROM zg.classroom c ORDER BY name, classroom_id""")
    return s.Classrooms(items=[s.Classroom.model_validate(row) for row in rows])


def layout(db, classroom_id, year):
    """按指定年度回读教室布局和座位占用。"""
    base = room(db, classroom_id, legacy=True)
    base = query(db, """SELECT classroom_id,name,(to_jsonb(c)->>'layout_revision')::bigint AS layout_revision
                 FROM zg.classroom c WHERE classroom_id = :id""", id=classroom_id).one()
    if base["layout_revision"] is None:
        return s.Layout(**base, cells=[], seat_count=0, assigned_count=0)
    rows = query(db, f"""SELECT l.*, {_PERSON.replace(' AS name', ' AS member_name')}
        FROM zg.classroom_layout_cell l
        LEFT JOIN zg.seat_assignment sa ON sa.seat_id = l.cell_id AND sa.camp_year = :year
        LEFT JOIN zg.account a ON a.account_id = sa.account_id {_PROFILE_JOIN}
        WHERE l.classroom_id = :id ORDER BY row_no,col_no""", year=year, id=classroom_id)
    cells = [s.OccupiedCell(**row, assignment=s.Member(account_id=row["account_id"],
             username=row["username"], name=row["member_name"], school=row["school"])
             if row["account_id"] is not None else None) for row in rows]
    return s.Layout(**base, cells=cells, seat_count=sum(cell.is_active is True for cell in cells),
                    assigned_count=sum(cell.assignment is not None for cell in cells))


def seat(row):
    """转换可能为空的分配查询结果。"""
    return s.Seat.model_validate(row) if row["seat_id"] is not None else None


def camp_years(db, account_id=None):
    """读取全部年度，或指定成员的参营年度。"""
    if account_id is not None:
        account = query(db, "SELECT camp_periods FROM zg.account WHERE account_id=:id", id=account_id).one_or_none()
        if account is None:
            raise HTTPException(404, "成员不存在")
        return s.CampYears(years=sorted({year for year in account["camp_periods"] or []
                                         if year is not None and 1000 <= year <= 9999}, reverse=True))
    rows = query(db, """SELECT DISTINCT year FROM zg.account a CROSS JOIN LATERAL unnest(a.camp_periods) AS year
        WHERE year BETWEEN 1000 AND 9999 ORDER BY year DESC""")
    return s.CampYears(years=[row["year"] for row in rows])


def camp_schools(db, year):
    """按候选名单相同口径去重院校，未填写项排在末尾。"""
    rows = query(db, f"""SELECT DISTINCT school FROM (SELECT {_PERSON} FROM zg.account a {_PROFILE_JOIN}
        WHERE a.camp_periods @> ARRAY[CAST(:year AS integer)]) AS candidates ORDER BY school NULLS LAST""", year=year)
    return s.CampSchools(schools=[row["school"] for row in rows])


def candidates(db, year, q, school, offset, limit, *, school_missing=False):
    """查询当年参营名单，支持姓名、用户名和学校组合筛选。"""
    rows = query(db, f"""WITH candidates AS (SELECT {_PERSON}, {_SEAT}
        FROM zg.account a {_PROFILE_JOIN} {_ASSIGNMENT} WHERE a.camp_periods @> ARRAY[CAST(:year AS integer)])
        SELECT * FROM candidates WHERE
        (:q = '' OR strpos(lower(username),lower(:q)) > 0 OR strpos(lower(name),lower(:q)) > 0)
        AND (CAST(:school AS text) IS NULL OR school = :school)
        AND (NOT :school_missing OR school IS NULL)
        ORDER BY username, account_id LIMIT :fetch OFFSET :offset""", year=year, q=q,
        school=school, school_missing=school_missing, fetch=limit+1, offset=offset).all()
    return s.Candidates(items=[s.Candidate(**row, seat_assignment=seat(row)) for row in rows[:limit]],
                        next_offset=offset+limit if len(rows) > limit else None)


def member_seat(db, year, account_id, *, lock=False):
    """读取当年成员的当前座位，写入前在账号行加共享锁。"""
    row = query(db, f"""SELECT {_SEAT} FROM zg.account a {_ASSIGNMENT}
        WHERE a.account_id = :id AND a.camp_periods @> ARRAY[CAST(:year AS integer)]"""
        + (" FOR SHARE OF a" if lock else ""), year=year, id=account_id).one_or_none()
    if row is None:
        raise HTTPException(404, "账号未参加该年度训练营")
    return s.SeatResult(seat_assignment=seat(row))


def assign(db, year, account_id, body, actor):
    """原子分配或交换座位，并回读所有受影响成员。"""
    current = member_seat(db, year, account_id, lock=True).seat_assignment
    current_id = current.seat_id if current else None
    target = query(db, "SELECT is_active FROM zg.classroom_layout_cell WHERE cell_id=:id AND cell_type='seat'",
                   id=body.seat_id).one_or_none()
    if target is None:
        raise HTTPException(404, "目标座位不存在")
    taken = query(db, "SELECT account_id FROM zg.seat_assignment WHERE camp_year=:year AND seat_id=:id",
                  year=year, id=body.seat_id).one_or_none()
    occupant = taken["account_id"] if taken else None
    if not target["is_active"] or current_id != body.expected_current_seat_id or occupant != body.expected_target_account_id:
        conflict("座位已停用或分配状态已变化")
    if occupant and occupant != account_id and current_id is None:
        conflict("目标座位已占用，请先清空该座位")
    affected = [account_id]
    if current_id != body.seat_id:
        updates = [(account_id, body.seat_id)]
        if occupant is not None:
            affected.append(occupant)
            updates.append((occupant, current_id))
        for member, destination in updates:
            query(db, """INSERT INTO zg.seat_assignment(camp_year,account_id,seat_id,assigned_by_admin_account_id)
                VALUES (:year,:account,:seat,:actor) ON CONFLICT (camp_year,account_id) DO UPDATE
                SET seat_id=excluded.seat_id, assigned_by_admin_account_id=excluded.assigned_by_admin_account_id,
                assigned_at=now()""", year=year, account=member, seat=destination, actor=actor)
    return s.Changes(changes=[s.Change(account_id=member, **member_seat(db, year, member).model_dump())
                              for member in affected])


def clear(db, year, account_id, expected):
    """按预期座位清空指定年度分配。"""
    current = member_seat(db, year, account_id, lock=True).seat_assignment
    if current is None or current.seat_id != expected:
        conflict("座位分配状态已变化")
    query(db, "DELETE FROM zg.seat_assignment WHERE camp_year=:year AND account_id=:id", year=year, id=account_id)


def insert_cell(db, classroom_id, cell):
    """保存布局格并生成稳定标识。"""
    query(db, """INSERT INTO zg.classroom_layout_cell
        (cell_id,classroom_id,row_no,col_no,cell_type,seat_no,is_active)
        VALUES (:cell_id,:classroom_id,:row_no,:col_no,:cell_type,:seat_no,:is_active)""",
        classroom_id=classroom_id, cell_id=str(uuid4()), **cell.model_dump())


def edit(db, classroom_id, body):
    """按预期版本应用布局操作，并在提交时校验最终坐标。"""
    current = room(db, classroom_id, lock=True)
    if current["layout_revision"] != body.expected_layout_revision:
        conflict("布局版本已变化")
    db.execute(text("SET CONSTRAINTS zg.classroom_layout_cell_classroom_id_row_no_col_no_key DEFERRED"))
    rows = query(db, "SELECT seat_no FROM zg.classroom_layout_cell WHERE classroom_id=:id AND cell_type='seat'",
                 id=classroom_id)
    number = max((int(row["seat_no"]) for row in rows), default=0)
    for change in body.changes:
        if isinstance(change, s.Add):
            number += 1
            insert_cell(db, classroom_id, s.CellDraft(row_no=change.row_no, col_no=change.col_no,
                        cell_type="seat", seat_no=f"{number:02d}", is_active=change.is_active))
            continue
        params = {"id": change.cell_id, "classroom": classroom_id}
        where = "WHERE classroom_id=:classroom AND cell_id=:id AND cell_type='seat' RETURNING cell_id"
        if isinstance(change, s.Move):
            row = query(db, "UPDATE zg.classroom_layout_cell SET row_no=:row,col_no=:col " + where,
                        **params, row=change.row_no, col=change.col_no).one_or_none()
        else:
            if not change.is_active and query(db, "SELECT 1 FROM zg.seat_assignment WHERE seat_id=:id LIMIT 1",
                                            id=change.cell_id).one_or_none():
                conflict("已分配的座位不能停用")
            row = query(db, "UPDATE zg.classroom_layout_cell SET is_active=:active " + where,
                        **params, active=change.is_active).one_or_none()
        if row is None:
            raise HTTPException(404, "所选教室内未找到该座位")
    revision = query(db, """UPDATE zg.classroom SET layout_revision=layout_revision+1
        WHERE classroom_id=:id RETURNING layout_revision""", id=classroom_id).one()["layout_revision"]
    cells = query(db, "SELECT * FROM zg.classroom_layout_cell WHERE classroom_id=:id ORDER BY row_no,col_no",
                  id=classroom_id)
    return s.EditedLayout(classroom_id=classroom_id, layout_revision=revision,
                          cells=[s.Cell.model_validate(row) for row in cells])


def validate_import_target(db, target, name):
    """校验补录目标未配置布局，或待新建名称尚未存在。"""
    if target is not None and room(db, target, lock=True)["layout_revision"] is not None:
        conflict("教室已有布局")
    if name is not None and query(db, "SELECT 1 FROM zg.classroom WHERE name=:name LIMIT 1", name=name).one_or_none():
        conflict("教室名称已存在")


def save_preview(db, actor, target, name, cells):
    """保存可在不同进程确认的有效预览。"""
    validate_import_target(db, target, name)
    preview = uuid4()
    query(db, "DELETE FROM zg.seating_import_preview WHERE expires_at <= now()")
    query(db, """INSERT INTO zg.seating_import_preview(preview_id,actor,target_classroom_id,new_classroom_name,cells)
        VALUES (:preview,:actor,:target,:name,CAST(:cells AS jsonb))""", preview=preview, actor=actor,
        target=target, name=name, cells=json.dumps([cell.model_dump() for cell in cells], ensure_ascii=False))
    return preview


def confirm(db, actor, preview_id):
    """确认有效预览，原子创建布局并消费标识。"""
    row = query(db, """SELECT * FROM zg.seating_import_preview WHERE preview_id=:id
        AND actor=:actor AND expires_at > now() FOR UPDATE""", id=preview_id, actor=actor).one_or_none()
    if row is None:
        conflict("预览已失效，请重新上传")
    target, name = row["target_classroom_id"], row["new_classroom_name"]
    validate_import_target(db, target, name)
    if target is None:
        target = str(uuid4())
        query(db, "INSERT INTO zg.classroom(classroom_id,name,seat_ids,layout_revision) VALUES (:id,:name,'{}',1)",
              id=target, name=name)
    else:
        query(db, "UPDATE zg.classroom SET layout_revision=1 WHERE classroom_id=:id", id=target)
    cells = [s.CellDraft.model_validate(cell) for cell in row["cells"]]
    for cell in cells:
        insert_cell(db, target, cell)
    query(db, "DELETE FROM zg.seating_import_preview WHERE preview_id=:id", id=preview_id)
    return s.ImportedLayout(classroom_id=target, seat_count=sum(cell.is_active is True for cell in cells))
