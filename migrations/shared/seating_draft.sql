-- 评审草稿。仅在隔离库执行，既有 seat_ids 不用于推导布局。
BEGIN;
ALTER TABLE zg.classroom ADD COLUMN layout_revision bigint CHECK (layout_revision > 0);
ALTER TABLE zg.account ADD COLUMN camp_periods integer[] NOT NULL DEFAULT '{}',
    ADD CONSTRAINT seating_camp_years CHECK (
        array_position(camp_periods, NULL) IS NULL AND
        (cardinality(camp_periods) = 0 OR (array_ndims(camp_periods) = 1 AND
        1000 <= ALL(camp_periods) AND 9999 >= ALL(camp_periods))));
CREATE INDEX seating_account_camp_idx ON zg.account USING gin (camp_periods);
CREATE TABLE zg.classroom_layout_cell (
    cell_id text PRIMARY KEY,
    classroom_id text NOT NULL REFERENCES zg.classroom(classroom_id),
    row_no integer NOT NULL CHECK (row_no BETWEEN 1 AND 40),
    col_no integer NOT NULL CHECK (col_no BETWEEN 1 AND 40),
    cell_type text NOT NULL CHECK (cell_type IN ('seat','podium','door','window','front_door','back_door','blocked')),
    seat_no text,
    is_active boolean,
    UNIQUE (classroom_id, row_no, col_no) DEFERRABLE INITIALLY IMMEDIATE,
    UNIQUE (classroom_id, seat_no),
    CHECK ((cell_type = 'seat' AND seat_no IS NOT NULL AND is_active IS NOT NULL)
        OR (cell_type <> 'seat' AND seat_no IS NULL AND is_active IS NULL)),
    UNIQUE (cell_id, is_active)
);
CREATE TABLE zg.seat_assignment (
    camp_year integer NOT NULL CHECK (camp_year BETWEEN 1000 AND 9999),
    account_id text NOT NULL REFERENCES zg.account(account_id),
    seat_id text NOT NULL,
    seat_is_active boolean GENERATED ALWAYS AS (true) STORED,
    assigned_by_admin_account_id text NOT NULL,
    assigned_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (camp_year, account_id),
    UNIQUE (camp_year, seat_id) DEFERRABLE INITIALLY DEFERRED,
    FOREIGN KEY (seat_id, seat_is_active) REFERENCES zg.classroom_layout_cell(cell_id, is_active)
);
CREATE INDEX seating_assign_account_idx ON zg.seat_assignment(account_id);
CREATE INDEX seating_assign_seat_idx ON zg.seat_assignment(seat_id);
CREATE FUNCTION zg.seating_require_camp() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM zg.account
        WHERE account_id = NEW.account_id AND camp_periods @> ARRAY[NEW.camp_year] FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'account is not enrolled' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER seating_require_camp BEFORE INSERT OR UPDATE OF account_id, camp_year ON zg.seat_assignment
    FOR EACH ROW EXECUTE FUNCTION zg.seating_require_camp();
CREATE FUNCTION zg.seating_validate_camp_periods() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF cardinality(NEW.camp_periods) <> (SELECT count(DISTINCT y) FROM unnest(NEW.camp_periods) AS y)
        OR EXISTS (SELECT 1 FROM zg.seat_assignment s WHERE s.account_id = OLD.account_id
            AND NOT (NEW.camp_periods @> ARRAY[s.camp_year])) THEN
        RAISE EXCEPTION 'duplicate camp year or camp year in use' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER seating_validate_camp_periods BEFORE INSERT OR UPDATE OF camp_periods ON zg.account
    FOR EACH ROW EXECUTE FUNCTION zg.seating_validate_camp_periods();
CREATE TABLE zg.seating_import_preview (
    preview_id uuid PRIMARY KEY,
    actor text NOT NULL,
    target_classroom_id text REFERENCES zg.classroom(classroom_id) ON DELETE CASCADE,
    new_classroom_name text,
    cells jsonb NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '20 minutes'),
    CHECK ((target_classroom_id IS NULL) <> (new_classroom_name IS NULL))
);
CREATE INDEX seating_preview_expiry_idx ON zg.seating_import_preview(expires_at);
COMMIT;
