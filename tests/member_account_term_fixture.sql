-- 用于临时 PostgreSQL 集群。复合类型及函数取自共享目录只读快照（2026-12-05）。
-- 聚合源表仅保留触发器读取的列。生产结构和授权以实际迁移为准。
CREATE SCHEMA zg;
CREATE TYPE zg.acct_duty_kind AS ENUM ('student', 'lecturer', 'ta', 'department_officer', 'department_head');
CREATE DOMAIN zg.argon2id_phc AS text CHECK ((VALUE ~ '^\$argon2id\$v=19\$m=[1-9][0-9]*,t=[1-9][0-9]*,p=[1-9][0-9]*\$[A-Za-z0-9+/]{11,}\$[A-Za-z0-9+/]{22,}$'::text));
CREATE TYPE zg.acct_active_duty AS (term_id text, kind zg.acct_duty_kind);
CREATE TYPE zg.acct_certification_ref AS (certification_id text, level text, granted boolean, granted_at timestamp with time zone, approved_by_name text, certificate text);
CREATE TYPE zg.acct_duty_history AS (term_id text, department_at_start text, started_at timestamp with time zone, ended_at timestamp with time zone, duration_seconds bigint);
CREATE TYPE zg.acct_head_scope AS (term_id text, officer_account_ids text[], student_account_ids text[], ta_account_ids text[], lecturer_account_ids text[]);
CREATE TYPE zg.acct_learning_course AS (course_id text, completed boolean, chapter_completion jsonb, assignment_id text, started_at timestamp with time zone, finished_at timestamp with time zone);
CREATE TYPE zg.acct_lecturer_assignment AS (term_id text, teaching_assignment_id text, course_id text, started_at timestamp with time zone, ended_at timestamp with time zone);
CREATE TYPE zg.acct_login AS (username text, password_hash zg.argon2id_phc);
CREATE TYPE zg.acct_notification_prefs AS (master boolean, forum boolean, learning boolean, agent boolean);
CREATE TYPE zg.acct_personal AS (name text, avatar text, school text, major text, grade text, student_number text, training_status text, engineer_level text);
CREATE TYPE zg.acct_received_message_ref AS (message_id text, is_read boolean, is_deleted boolean);
CREATE TYPE zg.acct_tutor_assignment AS (term_id text, teaching_assignment_id text, course_id text, started_at timestamp with time zone, ended_at timestamp with time zone, student_account_ids text[]);
CREATE TYPE zg.acct_achievements AS (certifications zg.acct_certification_ref[], badge_ids text[]);
CREATE TYPE zg.acct_duties AS (department text, active zg.acct_active_duty[], history zg.acct_duty_history[], "TA" zg.acct_tutor_assignment[], "LA" zg.acct_lecturer_assignment[], "HS" zg.acct_head_scope[]);
CREATE TYPE zg.acct_learning AS (route_id text, courses zg.acct_learning_course[]);
CREATE TYPE zg.acct_settings AS (theme text, layout text, notification_prefs zg.acct_notification_prefs);

CREATE TABLE zg.teaching_assignment (teaching_assignment_id text, term_id text, course_id text, account_id text,
    kind zg.acct_duty_kind, started_at timestamptz, ended_at timestamptz);
CREATE TABLE zg.teaching_member (teaching_assignment_id text, student_account_id text);
CREATE TABLE zg.head_member (term_id text, category text, member_account_id text);
CREATE TABLE zg.chapter (course_id text, chapter_id text);
CREATE TABLE zg.account_chapter_state (account_id text, course_id text, chapter_id text,
    all_done boolean, required jsonb, optional jsonb, classified boolean);
CREATE TABLE zg.submission (submission_id text, assignment_id text);
CREATE TABLE zg.enrollment_data (account_id text, course_id text, completed boolean,
    submission_id text, started_at timestamptz, finished_at timestamptz);
CREATE TABLE zg.certification (certification_id text, student_id text, level text, status text,
    admin_at bigint, admin_name text, cert_url text);
CREATE TABLE zg.badge_award (badge_award_id text, owner_id text);
CREATE TABLE zg.received_message (message_id text, account_id text, is_read boolean, is_deleted boolean);

CREATE OR REPLACE FUNCTION zg.menu_scopes(active zg.acct_active_duty[])
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE STRICT
 SET search_path TO 'pg_catalog', 'zg'
AS $function$
 SELECT CASE WHEN cardinality(active)>0 THEN ARRAY['student'] ELSE '{}'::text[] END
  || CASE WHEN EXISTS(SELECT FROM unnest(active) a WHERE a.kind='ta') THEN ARRAY['ta'] ELSE '{}'::text[] END
  || CASE WHEN EXISTS(SELECT FROM unnest(active) a WHERE a.kind='department_head') THEN ARRAY['department_head'] ELSE '{}'::text[] END
$function$;

CREATE OR REPLACE FUNCTION zg.legacy_menu(active zg.acct_active_duty[])
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE STRICT
 SET search_path TO 'pg_catalog', 'zg'
AS $function$
 SELECT array_remove(ARRAY[CASE WHEN 'department_head'=ANY(m) THEN 'mgmt' END, CASE WHEN 'ta'=ANY(m) THEN 'ta' END,
   CASE WHEN m=ARRAY['student'] THEN 'student' END],NULL) FROM (SELECT zg.menu_scopes(active) AS m) s
$function$;

CREATE TABLE zg.account (
    account_id text PRIMARY KEY,
    session_id uuid,
    login zg.acct_login NOT NULL,
    personal zg.acct_personal NOT NULL,
    "职务" zg.acct_duties NOT NULL,
    learning zg.acct_learning NOT NULL,
    achievements zg.acct_achievements NOT NULL,
    received_messages zg.acct_received_message_ref[] NOT NULL,
    settings zg.acct_settings NOT NULL,
    username text GENERATED ALWAYS AS ((login).username) STORED UNIQUE,
    password_hash zg.argon2id_phc GENERATED ALWAYS AS (
        CASE WHEN cardinality(("职务").active) > 0 THEN (login).password_hash::text END
    ) STORED,
    name text GENERATED ALWAYS AS ((personal).name) STORED,
    roles text[] GENERATED ALWAYS AS (zg.legacy_menu(("职务").active)) STORED,
    CHECK ((login).username IS NOT NULL AND (login).password_hash IS NOT NULL),
    CHECK ((personal).name IS NOT NULL AND (personal).school IS NOT NULL AND (personal).major IS NOT NULL
        AND (personal).grade IS NOT NULL AND (personal).training_status IS NOT NULL AND (personal).engineer_level IS NOT NULL),
    CHECK ((settings).theme IS NOT NULL AND (settings).theme IN ('light', 'dark')
        AND (settings).layout IS NOT NULL AND (settings).layout IN ('standard', 'wide')
        AND (settings).notification_prefs IS NOT NULL)
);
CREATE TABLE zg.account_term (
    term_id text PRIMARY KEY,
    account_id text NOT NULL REFERENCES zg.account,
    kind zg.acct_duty_kind NOT NULL,
    department_at_start text,
    title text NOT NULL,
    started_at timestamptz,
    ended_at timestamptz,
    legacy_start_unknown boolean NOT NULL,
    UNIQUE (term_id, account_id, kind),
    CHECK ((started_at IS NULL) = legacy_start_unknown),
    CHECK (ended_at >= started_at)
);
CREATE UNIQUE INDEX account_term_current ON zg.account_term (account_id, kind, COALESCE(department_at_start, ''))
WHERE ended_at IS NULL;
CREATE TABLE zg.service_account (
    account_id uuid PRIMARY KEY, username varchar(128), name varchar(128), password_hash text, roles text[], session_id uuid,
    CHECK (cardinality(roles) > 0 AND array_ndims(roles) = 1 AND array_lower(roles, 1) = 1
        AND roles <@ ARRAY['student', 'ta', 'mgmt']::text[])
);
CREATE TABLE zg.learning_student_identity (
    service_account_id uuid PRIMARY KEY,
    student_id text NOT NULL UNIQUE REFERENCES zg.account ON DELETE CASCADE
);

CREATE OR REPLACE FUNCTION zg.account_awards(aid text)
 RETURNS zg.acct_achievements
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'zg'
AS $function$
 SELECT ROW(ARRAY(SELECT ROW(certification_id,level,status='passed',CASE WHEN status='passed' THEN to_timestamp(admin_at::double precision/1000) END,CASE WHEN status='passed' THEN admin_name END,cert_url)::zg.acct_certification_ref
   FROM zg.certification WHERE student_id=aid ORDER BY certification_id),
   ARRAY(SELECT badge_award_id FROM zg.badge_award WHERE owner_id=aid ORDER BY badge_award_id))::zg.acct_achievements
$function$;

CREATE OR REPLACE FUNCTION zg.account_duties(aid text, dept text)
 RETURNS zg.acct_duties
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'zg'
AS $function$
 SELECT ROW(dept,
  ARRAY(SELECT ROW(t.term_id,t.kind)::zg.acct_active_duty FROM zg.account_term t WHERE t.account_id=aid AND ended_at IS NULL ORDER BY t.term_id),
  ARRAY(SELECT ROW(t.term_id,t.department_at_start,t.started_at,t.ended_at,floor(extract(epoch FROM (t.ended_at-t.started_at)))::bigint)::zg.acct_duty_history
    FROM zg.account_term t WHERE t.account_id=aid ORDER BY t.started_at NULLS FIRST,t.term_id),
  ARRAY(SELECT ROW(a.term_id,a.teaching_assignment_id,a.course_id,a.started_at,a.ended_at,
    ARRAY(SELECT m.student_account_id FROM zg.teaching_member m WHERE m.teaching_assignment_id=a.teaching_assignment_id ORDER BY m.student_account_id))::zg.acct_tutor_assignment
    FROM zg.teaching_assignment a WHERE a.account_id=aid AND a.kind='ta' ORDER BY a.started_at NULLS FIRST,a.teaching_assignment_id),
  ARRAY(SELECT ROW(a.term_id,a.teaching_assignment_id,a.course_id,a.started_at,a.ended_at)::zg.acct_lecturer_assignment
    FROM zg.teaching_assignment a WHERE a.account_id=aid AND a.kind='lecturer' ORDER BY a.started_at NULLS FIRST,a.teaching_assignment_id),
  ARRAY(SELECT ROW(t.term_id,ARRAY(SELECT member_account_id FROM zg.head_member WHERE term_id=t.term_id AND category='department_officer' ORDER BY 1),
   ARRAY(SELECT member_account_id FROM zg.head_member WHERE term_id=t.term_id AND category='student' ORDER BY 1),
   ARRAY(SELECT member_account_id FROM zg.head_member WHERE term_id=t.term_id AND category='ta' ORDER BY 1),
   ARRAY(SELECT member_account_id FROM zg.head_member WHERE term_id=t.term_id AND category='lecturer' ORDER BY 1))::zg.acct_head_scope
   FROM zg.account_term t WHERE t.account_id=aid AND t.kind='department_head' ORDER BY t.term_id)
 )::zg.acct_duties
$function$;

CREATE OR REPLACE FUNCTION zg.account_inbox(aid text)
 RETURNS zg.acct_received_message_ref[]
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'zg'
AS $function$
 SELECT ARRAY(SELECT ROW(message_id,is_read,is_deleted)::zg.acct_received_message_ref FROM zg.received_message WHERE account_id=aid ORDER BY message_id)
$function$;

CREATE OR REPLACE FUNCTION zg.account_learning_record(aid text, route text)
 RETURNS zg.acct_learning
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'zg'
AS $function$
 SELECT ROW(route,ARRAY(SELECT ROW(e.course_id,
  coalesce((SELECT bool_and(COALESCE(s.all_done,false)) FROM zg.chapter ch LEFT JOIN zg.account_chapter_state s ON
    (s.account_id,s.course_id,s.chapter_id)=(e.account_id,ch.course_id,ch.chapter_id) WHERE ch.course_id=e.course_id),e.completed),
  coalesce((SELECT jsonb_object_agg(s.chapter_id,jsonb_build_object('required',s.required,'optional',s.optional)) FROM zg.account_chapter_state s
    WHERE s.account_id=aid AND s.course_id=e.course_id AND s.classified),'{}'::jsonb),
  sub.assignment_id,e.started_at,e.finished_at)::zg.acct_learning_course FROM zg.enrollment_data e LEFT JOIN zg.submission sub ON sub.submission_id=e.submission_id
  WHERE e.account_id=aid ORDER BY e.course_id))::zg.acct_learning
$function$;

CREATE OR REPLACE FUNCTION zg.fill_account_collections()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'zg'
AS $function$
DECLARE duties zg.acct_duties; study zg.acct_learning; awards zg.acct_achievements; inbox zg.acct_received_message_ref[]; rank text;
BEGIN
 duties:=zg.account_duties(NEW.account_id,(NEW."职务").department);
 study:=zg.account_learning_record(NEW.account_id,(NEW.learning).route_id);
 awards:=zg.account_awards(NEW.account_id); inbox:=zg.account_inbox(NEW.account_id);
 IF (TG_OP='INSERT' OR NEW."职务" IS DISTINCT FROM OLD."职务") AND
   (to_jsonb(NEW."职务")-'department') IS NOT NULL AND (to_jsonb(NEW."职务")-'department') IS DISTINCT FROM (to_jsonb(duties)-'department') AND
   EXISTS(SELECT 1 FROM jsonb_each(to_jsonb(NEW."职务")-'department') j WHERE j.value<>'null'::jsonb AND j.value IS DISTINCT FROM (to_jsonb(duties)->j.key)) THEN
   RAISE EXCEPTION 'Use account_term, teaching_assignment, teaching_member and head_member for duty changes' USING ERRCODE='23514'; END IF;
 IF (TG_OP='INSERT' OR NEW.learning IS DISTINCT FROM OLD.learning) AND (NEW.learning).courses IS NOT NULL AND (NEW.learning).courses IS DISTINCT FROM study.courses
  OR (TG_OP='INSERT' OR NEW.achievements IS DISTINCT FROM OLD.achievements) AND NEW.achievements IS DISTINCT FROM NULL AND NEW.achievements IS DISTINCT FROM awards
  OR (TG_OP='INSERT' OR NEW.received_messages IS DISTINCT FROM OLD.received_messages) AND NEW.received_messages IS NOT NULL AND NEW.received_messages IS DISTINCT FROM inbox THEN
   RAISE EXCEPTION 'Edit enrollment, task, award or inbox source records' USING ERRCODE='23514'; END IF;
 SELECT c.level INTO rank FROM unnest(awards.certifications) c WHERE c.granted ORDER BY array_position(ARRAY['初阶','中阶','高阶','卓越'],c.level) DESC NULLS LAST LIMIT 1;
 IF rank IS NOT NULL THEN NEW.personal.engineer_level:=rank; END IF;
 NEW."职务":=duties; NEW.learning:=study; NEW.achievements:=awards; NEW.received_messages:=inbox;
 IF cardinality(duties.active)=0 THEN NEW.session_id:=NULL; END IF;
 RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION zg.refresh_account_collections()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'zg', 'pg_temp'
AS $function$
DECLARE ids text[]; oldrow jsonb; newrow jsonb; vals jsonb[]; key text;
BEGIN
 IF TG_OP<>'INSERT' THEN oldrow:=to_jsonb(OLD); END IF;
 IF TG_OP<>'DELETE' THEN newrow:=to_jsonb(NEW); END IF;
 vals:=ARRAY[oldrow,newrow];
 CASE TG_TABLE_NAME
 WHEN 'task','chapter' THEN
  SELECT array_agg(DISTINCT e.account_id) INTO ids FROM zg.enrollment_data e WHERE e.course_id IN (oldrow->>'course_id',newrow->>'course_id');
 WHEN 'teaching_member' THEN
  SELECT array_agg(DISTINCT a.account_id) INTO ids FROM zg.teaching_assignment a WHERE a.teaching_assignment_id IN (oldrow->>'teaching_assignment_id',newrow->>'teaching_assignment_id');
 WHEN 'head_member' THEN
  SELECT array_agg(DISTINCT t.account_id) INTO ids FROM zg.account_term t WHERE t.term_id IN (oldrow->>'term_id',newrow->>'term_id');
 ELSE
  key:=CASE TG_TABLE_NAME WHEN 'badge_award' THEN 'owner_id' WHEN 'certification' THEN 'student_id' ELSE 'account_id' END;
  SELECT array_agg(DISTINCT v->>key) INTO ids FROM unnest(vals) v;
 END CASE;
 PERFORM a.account_id FROM zg.account a WHERE a.account_id=ANY(ids) ORDER BY a.account_id FOR UPDATE;
 UPDATE zg.account SET "职务"="职务" WHERE account_id=ANY(ids);
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION zg.require_recorded_start()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
BEGIN IF NEW.started_at IS NULL THEN RAISE EXCEPTION 'A new term or assignment requires a start time' USING ERRCODE='23514'; END IF; RETURN NEW; END $function$;

CREATE OR REPLACE FUNCTION zg.term_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'zg'
AS $function$
BEGIN
 IF TG_OP='UPDATE' AND (OLD.ended_at IS NOT NULL OR
   ROW(NEW.term_id,NEW.account_id,NEW.kind,NEW.department_at_start,NEW.started_at,NEW.legacy_start_unknown)
    IS DISTINCT FROM ROW(OLD.term_id,OLD.account_id,OLD.kind,OLD.department_at_start,OLD.started_at,OLD.legacy_start_unknown)) THEN
  RAISE EXCEPTION 'Close an existing term or create a new term' USING ERRCODE='23514'; END IF;
 IF NEW.started_at > clock_timestamp() OR NEW.ended_at > clock_timestamp() THEN RAISE EXCEPTION 'Term dates must already have taken effect' USING ERRCODE='23514'; END IF;
 NEW.title := CASE NEW.kind WHEN 'department_officer' THEN coalesce(NEW.department_at_start,'')||'干事' WHEN 'department_head' THEN coalesce(NEW.department_at_start,'')||'部长'
   WHEN 'lecturer' THEN '讲师' WHEN 'ta' THEN '助教' ELSE '学员' END;
 RETURN NEW;
END $function$;

CREATE TRIGGER fill_account_collections BEFORE INSERT OR UPDATE OF personal, "职务", learning, achievements, received_messages
    ON zg.account FOR EACH ROW EXECUTE FUNCTION zg.fill_account_collections();
CREATE TRIGGER require_start BEFORE INSERT ON zg.account_term FOR EACH ROW EXECUTE FUNCTION zg.require_recorded_start();
CREATE TRIGGER term_guard BEFORE INSERT OR UPDATE ON zg.account_term FOR EACH ROW EXECUTE FUNCTION zg.term_guard();
CREATE TRIGGER refresh_account AFTER INSERT OR DELETE OR UPDATE ON zg.account_term
    FOR EACH ROW EXECUTE FUNCTION zg.refresh_account_collections();
