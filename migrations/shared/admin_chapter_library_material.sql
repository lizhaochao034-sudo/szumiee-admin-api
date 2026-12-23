-- 仅用于隔离库或经维护方批准后执行。依赖资料版本表及章节复合键。
BEGIN;

CREATE TABLE zg.admin_chapter_library_material (
    course_id text NOT NULL,
    chapter_id text NOT NULL,
    pos integer NOT NULL CHECK (pos BETWEEN 1 AND 100),
    library_file_id uuid NOT NULL,
    library_content_version bigint NOT NULL,
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 255),
    PRIMARY KEY (course_id, chapter_id, pos),
    UNIQUE (course_id, chapter_id, library_file_id),
    FOREIGN KEY (course_id, chapter_id) REFERENCES zg.chapter (course_id, chapter_id) ON DELETE CASCADE,
    FOREIGN KEY (library_file_id, library_content_version)
        REFERENCES zg.admin_library_file_version (file_id, content_version)
);

CREATE INDEX admin_chapter_library_file_idx ON zg.admin_chapter_library_material (library_file_id);

COMMIT;
