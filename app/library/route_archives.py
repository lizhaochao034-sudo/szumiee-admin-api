"""读取归档路线保留的发布快照及其固定资料版本。"""

from fastapi import Request
from sqlalchemy import text
from sqlalchemy.engine import Connection

from app.auth.schemas import Identity
from app.learning.common import MAX_OFFSET
from app.library.repository import _VISIBLE, _scope
from app.library.schemas import RouteArchiveFile, RouteArchivePage


def _array(expression: str) -> str:
    return f"CASE WHEN jsonb_typeof({expression}) = 'array' THEN {expression} ELSE '[]'::jsonb END"


_UUID = r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
_QUERY = text(f"""
    WITH archived AS (
        SELECT r.route_id, archive.archived_at, release.snapshot, release.published_at,
               COALESCE(CASE WHEN jsonb_typeof(release.snapshot->'name') = 'string'
                             THEN NULLIF(btrim(release.snapshot->>'name'), '') END, r.name) AS route_name
        FROM zg.route r
        LEFT JOIN zg.admin_route_archive archive ON archive.route_id = r.route_id
        LEFT JOIN zg.learning_route_release release
            ON release.route_id = r.route_id AND release.published_at <= archive.archived_at
        WHERE r.status = 'archived'
    ), stages AS (
        SELECT a.route_id, stage.value
        FROM archived a
        CROSS JOIN LATERAL jsonb_array_elements({_array("a.snapshot->'stages'")}) stage
    ), pins AS (
        SELECT DISTINCT s.route_id, course.value->>'course_id' AS course_id,
               CASE WHEN course.value->>'course_version_id' ~* '{_UUID}'
                    THEN CAST(course.value->>'course_version_id' AS uuid) END AS version_id
        FROM stages s
        CROSS JOIN LATERAL jsonb_array_elements({_array("s.value->'courses'")}) course
    ), courses AS (
        SELECT p.route_id, cv.snapshot
        FROM pins p
        JOIN archived a USING (route_id)
        LEFT JOIN zg.admin_course_version cv ON cv.course_id = p.course_id AND cv.version_id = p.version_id
            AND cv.status = 'published' AND cv.published_at <= a.published_at
    ), chapters AS (
        SELECT c.route_id, chapter.value
        FROM courses c
        CROSS JOIN LATERAL jsonb_array_elements({_array("c.snapshot->'chapters'")}) chapter
    ), materials AS (
        SELECT c.route_id, material.value, false AS chapter_material
        FROM courses c
        CROSS JOIN LATERAL jsonb_array_elements({_array("c.snapshot->'materials'")}) material
        UNION ALL
        SELECT ch.route_id, material.value, true
        FROM chapters ch
        CROSS JOIN LATERAL jsonb_array_elements({_array("ch.value->'library_materials'")}) material
    ), file_pins AS (
        SELECT DISTINCT route_id,
               CASE WHEN value->>'library_file_id' ~* '{_UUID}'
                    THEN CAST(value->>'library_file_id' AS uuid) END AS file_id,
               CASE WHEN value->>'library_content_version' ~ '^[1-9][0-9]{{0,18}}$' THEN
                   CASE WHEN CAST(value->>'library_content_version' AS numeric) <= 9223372036854775807
                        THEN CAST(value->>'library_content_version' AS bigint) END
               END AS content_version
        FROM materials
        WHERE chapter_material OR jsonb_typeof(value) IS DISTINCT FROM 'object'
           OR value->>'library_file_id' IS NOT NULL OR value->>'library_content_version' IS NOT NULL
    ), resolved AS (
        SELECT p.route_id, p.file_id, p.content_version, f.title, v.filename
        FROM file_pins p
        LEFT JOIN zg.admin_library_file AS f ON f.file_id = p.file_id AND {_VISIBLE}
        LEFT JOIN zg.admin_library_file_version v
            ON v.file_id = f.file_id AND v.content_version = p.content_version
    ), page AS (
        SELECT a.archived_at, a.route_id, a.route_name, r.file_id, r.title, r.filename, r.content_version
        FROM resolved r JOIN archived a USING (route_id)
        WHERE r.filename IS NOT NULL
        ORDER BY a.archived_at DESC, a.route_id, r.file_id, r.content_version
        LIMIT :fetch_count OFFSET :offset
    ), coverage AS (
        SELECT EXISTS (
            SELECT 1 FROM archived
            WHERE snapshot IS NULL OR jsonb_typeof(snapshot->'stages') IS DISTINCT FROM 'array'
               OR jsonb_typeof(snapshot->'name') IS DISTINCT FROM 'string'
               OR btrim(snapshot->>'name') = ''
            UNION ALL
            SELECT 1 FROM stages WHERE jsonb_typeof(value->'courses') IS DISTINCT FROM 'array'
            UNION ALL
            SELECT 1 FROM courses WHERE jsonb_typeof(snapshot->'materials') IS DISTINCT FROM 'array'
               OR jsonb_typeof(snapshot->'chapters') IS DISTINCT FROM 'array'
            UNION ALL
            SELECT 1 FROM chapters WHERE jsonb_typeof(value) IS DISTINCT FROM 'object'
               OR (value ? 'library_materials' AND jsonb_typeof(value->'library_materials') IS DISTINCT FROM 'array')
            UNION ALL
            SELECT 1 FROM resolved WHERE filename IS NULL
        ) AS partial
    )
    SELECT page.*, coverage.partial
    FROM coverage LEFT JOIN page ON TRUE
    ORDER BY page.archived_at DESC, page.route_id, page.file_id, page.content_version
""")


def listRouteArchiveFiles(connection: Connection, request: Request, admin: Identity,
                          offset: int, limit: int) -> RouteArchivePage:
    """按固定版本查询资料，并在整页为空时保留全局覆盖标记。"""
    # 读取角色遇到行级过滤时整次读取失败，避免把不完整覆盖报告为已验证。
    connection.execute(text('SET LOCAL row_security = off'))
    rows = connection.execute(_QUERY, {
        **_scope(request, admin), 'offset': offset, 'fetch_count': limit + 1,
    }).mappings().all()
    next_offset = offset + limit
    return RouteArchivePage(
        items=[RouteArchiveFile.model_validate(row) for row in rows[:limit] if row['file_id'] is not None],
        next_offset=next_offset if len(rows) > limit and next_offset <= MAX_OFFSET else None,
        partial=rows[0]['partial'],
    )
