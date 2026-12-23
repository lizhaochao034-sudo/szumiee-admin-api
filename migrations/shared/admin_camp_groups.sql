-- 期次名单由 seating_draft.sql 的 camp_periods 提供，小组通过正式名单单独导入。
BEGIN;
CREATE TABLE zg.admin_camp_group (
    camp_year integer NOT NULL CHECK (camp_year BETWEEN 1900 AND 9999),
    group_id uuid NOT NULL,
    name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
    leader_account_id text,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    PRIMARY KEY (camp_year, group_id)
);
CREATE TABLE zg.admin_camp_group_member (
    camp_year integer NOT NULL,
    group_id uuid NOT NULL,
    account_id text NOT NULL REFERENCES zg.account(account_id),
    PRIMARY KEY (camp_year, group_id, account_id),
    UNIQUE (camp_year, account_id),
    FOREIGN KEY (camp_year, group_id) REFERENCES zg.admin_camp_group(camp_year, group_id)
);
ALTER TABLE zg.admin_camp_group ADD CONSTRAINT admin_camp_leader_membership
    FOREIGN KEY (camp_year, group_id, leader_account_id)
    REFERENCES zg.admin_camp_group_member(camp_year, group_id, account_id);
COMMIT;
