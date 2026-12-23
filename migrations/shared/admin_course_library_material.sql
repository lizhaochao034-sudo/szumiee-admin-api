-- 先应用资料库版本表。仅在隔离环境或维护方批准后执行。
ALTER TABLE zg.course_material
    ADD COLUMN library_file_id uuid,
    ADD COLUMN library_content_version bigint,
    ADD CONSTRAINT course_material_library_pair CHECK (
        (library_file_id IS NULL AND library_content_version IS NULL) OR
        (library_file_id IS NOT NULL AND library_content_version IS NOT NULL AND oss_key IS NULL AND url IS NULL)
    ),
    ADD CONSTRAINT course_material_library_version_fk FOREIGN KEY (library_file_id, library_content_version)
        REFERENCES zg.admin_library_file_version (file_id, content_version);
CREATE INDEX course_material_library_file_idx ON zg.course_material (library_file_id)
    WHERE library_file_id IS NOT NULL;
