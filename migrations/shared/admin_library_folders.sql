-- 先于 admin_library.sql 应用，写入权限按部署角色单独授予。
CREATE TABLE zg.admin_library_folder (
    folder_id uuid PRIMARY KEY,
    parent_id uuid REFERENCES zg.admin_library_folder (folder_id),
    kind text NOT NULL CHECK (length(kind) BETWEEN 1 AND 32),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
    archived_at timestamptz,
    version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
    CHECK (parent_id IS DISTINCT FROM folder_id)
);
CREATE UNIQUE INDEX admin_library_folder_active_name
    ON zg.admin_library_folder (parent_id, kind, lower(name)) NULLS NOT DISTINCT
    WHERE archived_at IS NULL;
CREATE INDEX admin_library_folder_parent ON zg.admin_library_folder (parent_id);
