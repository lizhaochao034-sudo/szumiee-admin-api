-- 保留任命时的类别、训练营期次与操作人。任期结束时保留记录。
CREATE TABLE IF NOT EXISTS zg.admin_assistant_appointment (
    term_id text PRIMARY KEY REFERENCES zg.account_term(term_id),
    assistant_type text NOT NULL CHECK (assistant_type IN ('association', 'camp')),
    camp_year integer,
    admin_id text NOT NULL,
    CHECK ((assistant_type = 'camp' AND camp_year IS NOT NULL AND camp_year BETWEEN 1900 AND 9999)
        OR (assistant_type = 'association' AND camp_year IS NULL))
);
