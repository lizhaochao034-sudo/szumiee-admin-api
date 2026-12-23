"""为九页验收临时库准备训练营座位和资料云盘。"""

from postgres_fixture import ROOT


def seedAssets(db):
    """按正式迁移构造座位和资料表，复用前序样本的营年、账号和课程。"""
    _seedSeating(db)
    _seedLibrary(db)
    db.execute('GRANT SELECT ON ALL TABLES IN SCHEMA zg TO progress_reader')

def _seedSeating(db):
    # 保留前序样本的营年，由正式迁移建立带约束的营年列。
    db.execute("""
        CREATE TABLE IF NOT EXISTS zg.classroom (
            classroom_id text PRIMARY KEY, name text NOT NULL, seat_ids text[]
        );
        ALTER TABLE zg.account RENAME COLUMN camp_periods TO sample_camp_periods;
    """)
    db.execute((ROOT / 'migrations/shared/seating_draft.sql').read_text(encoding='utf-8'))
    db.execute("""
        UPDATE zg.account SET camp_periods = COALESCE(sample_camp_periods, '{}');
        ALTER TABLE zg.account DROP COLUMN sample_camp_periods;
        INSERT INTO zg.classroom (classroom_id, name, seat_ids, layout_revision) VALUES
            ('A', '培训教室 A', '{}', 1), ('B', '实践教室 B', '{}', 1);
        INSERT INTO zg.classroom_layout_cell (cell_id, classroom_id, row_no, col_no, cell_type) VALUES
            ('A-podium', 'A', 1, 3, 'podium'), ('A-front', 'A', 1, 6, 'front_door'),
            ('A-window', 'A', 3, 1, 'window'), ('A-back', 'A', 5, 6, 'back_door'),
            ('B-podium', 'B', 1, 2, 'podium'), ('B-door', 'B', 4, 1, 'door');
        INSERT INTO zg.classroom_layout_cell (cell_id, classroom_id, row_no, col_no, cell_type, seat_no, is_active)
            SELECT 'A-' || r || c, 'A', r, c, 'seat', chr(63 + r) || '-' || (c - 1), (r, c) <> (4, 5)
            FROM generate_series(2, 4) AS r CROSS JOIN generate_series(2, 5) AS c WHERE c <> 4
            UNION ALL
            SELECT 'B-' || r || c, 'B', r, c, 'seat', chr(63 + r) || '-' || c, true
            FROM generate_series(2, 3) AS r CROSS JOIN generate_series(1, 4) AS c;
        INSERT INTO zg.seat_assignment (camp_year, account_id, seat_id, assigned_by_admin_account_id) VALUES
            (2026, 'a', 'A-22', 'sampleadmin'), (2026, 'c', 'A-23', 'sampleadmin'),
            (2026, 'd', 'B-21', 'sampleadmin'), (2025, 'e', 'A-22', 'sampleadmin');
    """)

def _seedLibrary(db):
    for migration in ('admin_library_folders.sql', 'admin_library.sql'):
        db.execute((ROOT / 'migrations/shared' / migration).read_text(encoding='utf-8'))
    db.execute("""
        INSERT INTO zg.admin_library_folder (folder_id, parent_id, kind, name) VALUES
            ('00000000-0000-4000-8000-000000001001', NULL, 'general', '课程资料'),
            ('00000000-0000-4000-8000-000000001002', NULL, 'general', '训练营资料'),
            ('00000000-0000-4000-8000-000000001003', '00000000-0000-4000-8000-000000001001', 'general', 'C 语言');
    """)
    files = (
        (1011, None, '协会资料索引', '协会资料', '从这里查阅验收资料。'),
        (1012, 1001, '课程资料使用指南', '课程资料', '查阅课程资料后，可通过课程关联查看引用。'),
        (1013, 1003, 'C 语言练习说明', '课程资料', '完成输入输出与循环的语法练习。'),
        (1014, 1002, '2026 训练营签到须知', '训练营资料', '到场后核对教室和座位，按现场指引签到。'),
    )
    with db.transaction():
        for number, folder, title, category, description in files:
            fileId = f'00000000-0000-4000-8000-{number:012d}'
            folderId = f'00000000-0000-4000-8000-{folder:012d}' if folder is not None else None
            content = f'{title}\n\n{description}\n'.encode('utf-8')
            db.execute(
                """
                INSERT INTO zg.admin_library_file (file_id, folder_id, owner_id, title, category, description, purpose)
                VALUES (%s, %s, 'local:sampleadmin', %s, %s, %s, 'general')
                """,
                (fileId, folderId, title, category, description),
            )
            db.execute(
                """
                INSERT INTO zg.admin_library_file_version
                    (file_id, content_version, filename, media_type, size_bytes, content, actor_id)
                VALUES (%s, 1, %s, 'application/octet-stream', %s, %s, 'local:sampleadmin')
                """,
                (fileId, f'{title}.txt', len(content), content),
            )
        db.execute("""
            INSERT INTO zg.admin_library_file_reference (file_id, kind, target_id, owner_id)
            VALUES ('00000000-0000-4000-8000-000000001013', 'course', 'a', 'local:sampleadmin');
        """)

