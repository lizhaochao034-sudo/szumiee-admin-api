-- 依赖资料库和徽章基线。图标固定到不可变的资料内容版本。
BEGIN;
CREATE TABLE zg.admin_badge_icon (
    badge_id text PRIMARY KEY REFERENCES zg.badge (badge_id) ON DELETE CASCADE,
    file_id uuid NOT NULL,
    content_version bigint NOT NULL,
    FOREIGN KEY (file_id, content_version)
        REFERENCES zg.admin_library_file_version (file_id, content_version)
);
CREATE INDEX admin_badge_icon_file_idx ON zg.admin_badge_icon (file_id);
-- 培养端只读已绑定的光栅图，无需访问通用资料版本表。
CREATE VIEW zg.service_badge_icon AS
    SELECT i.badge_id, v.media_type, v.content
    FROM zg.admin_badge_icon i
    JOIN zg.admin_library_file_version v USING (file_id, content_version)
    WHERE v.media_type IN ('image/png', 'image/jpeg', 'image/webp');
COMMIT;
