-- A41–A46 共用资料。先部署 admin_library_folders.sql；写入仍受应用开关控制。
BEGIN;

CREATE TABLE IF NOT EXISTS zg.admin_library_file (
    file_id uuid PRIMARY KEY,
    folder_id uuid REFERENCES zg.admin_library_folder (folder_id),
    owner_id text NOT NULL,
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 255),
    category text,
    description text,
    purpose text NOT NULL CHECK (purpose IN ('general', 'avatar', 'template')),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    content_version bigint NOT NULL DEFAULT 1 CHECK (content_version BETWEEN 1 AND version),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    archived_at timestamptz
);

CREATE TABLE IF NOT EXISTS zg.admin_library_file_version (
    file_id uuid NOT NULL REFERENCES zg.admin_library_file (file_id),
    content_version bigint NOT NULL CHECK (content_version > 0),
    filename text NOT NULL CHECK (length(filename) BETWEEN 1 AND 255),
    media_type text NOT NULL CHECK (media_type IN ('application/octet-stream', 'image/png', 'image/jpeg', 'image/webp')),
    size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
    content bytea NOT NULL CHECK (octet_length(content) = size_bytes),
    actor_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (file_id, content_version)
);

-- 使用同事务插入版本，防止资料头指向不存在的内容。
DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'zg.admin_library_file'::regclass
                   AND conname = 'admin_library_file_current_version_fk') THEN
        ALTER TABLE zg.admin_library_file ADD CONSTRAINT admin_library_file_current_version_fk
            FOREIGN KEY (file_id, content_version)
            REFERENCES zg.admin_library_file_version (file_id, content_version)
            DEFERRABLE INITIALLY DEFERRED;
    END IF;
END $$;

-- 仅记录资料云盘显式建立的引用，不修改业务目标自身。
CREATE TABLE IF NOT EXISTS zg.admin_library_file_reference (
    file_id uuid NOT NULL REFERENCES zg.admin_library_file (file_id),
    kind text NOT NULL CHECK (kind IN ('course', 'certification', 'notification', 'badge', 'avatar')),
    target_id text NOT NULL CHECK (length(target_id) BETWEEN 1 AND 128),
    owner_id text NOT NULL,
    PRIMARY KEY (file_id, kind, target_id)
);

CREATE INDEX IF NOT EXISTS admin_library_file_folder_active_idx
    ON zg.admin_library_file (folder_id, updated_at DESC, file_id) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS admin_library_file_owner_active_idx
    ON zg.admin_library_file (owner_id, updated_at DESC, file_id) WHERE archived_at IS NULL;

COMMIT;
