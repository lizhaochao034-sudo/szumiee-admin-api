"""为本地验收准备通知、认证与徽章业务记录。"""

from pathlib import Path

from postgres_fixture import ROOT


SAMPLE_PDF = 'sample-certificate.pdf'


def seedRecords(db):
    """扩展学习和概览的临时表，复用真实后台记录迁移。"""
    db.execute("""
        CREATE TABLE zg.message (
            id text PRIMARY KEY CHECK (left(id, 4) = 'msg_'), title text NOT NULL,
            content text NOT NULL, sender_id text NOT NULL, sent_at bigint NOT NULL
        );
        CREATE TABLE zg.received_message (
            account_id text REFERENCES zg.account, message_id text REFERENCES zg.message,
            is_read boolean NOT NULL, is_deleted boolean NOT NULL,
            PRIMARY KEY (account_id, message_id)
        );
        ALTER TABLE zg.certification
            ADD COLUMN level text NOT NULL DEFAULT '初阶',
            ADD COLUMN minister_id text, ADD COLUMN minister_name text, ADD COLUMN minister_at bigint,
            ADD COLUMN admin_id text REFERENCES zg.admin_account, ADD COLUMN admin_name text,
            ADD COLUMN admin_at bigint, ADD COLUMN cert_url text, ADD COLUMN reject_reason text,
            ADD COLUMN rejected_by text, ADD COLUMN rejected_at bigint;
        ALTER TABLE zg.certification ALTER COLUMN level DROP DEFAULT;
        CREATE TYPE zg.acct_certification_ref AS (
            certification_id text, level text, granted boolean,
            granted_at timestamptz, approved_by_name text, certificate text
        );
        CREATE TYPE zg.achievements AS (certifications zg.acct_certification_ref[], badge_ids text[]);
        ALTER TABLE zg.account ADD COLUMN achievements zg.achievements;
        ALTER TABLE zg.badge ADD COLUMN type text NOT NULL DEFAULT 'study';
        ALTER TABLE zg.badge ALTER COLUMN type DROP DEFAULT;
        ALTER TABLE zg.badge_award
            ADD PRIMARY KEY (badge_award_id), ADD UNIQUE (badge_id, owner_id),
            ADD FOREIGN KEY (badge_id) REFERENCES zg.badge,
            ADD FOREIGN KEY (owner_id) REFERENCES zg.account,
            ADD COLUMN operator_id text REFERENCES zg.admin_account;
    """)
    for migration in (
        'admin_notifications.sql', 'admin_badges.sql', 'admin_certification_audit.sql',
        'admin_certification_resubmissions.sql', 'admin_certification_resubmission_view.sql',
        'admin_manual_certification_awards.sql',
    ):
        db.execute((ROOT / 'migrations/shared' / migration).read_text(encoding='utf-8'))

    operator = db.execute("SELECT admin_account_id, name FROM zg.admin_account WHERE account = 'sampleadmin'").fetchone()
    if operator is None:
        raise RuntimeError('请先初始化验收管理员 sampleadmin。')
    db.execute("""
        CREATE TEMP TABLE sample_records_context AS
            SELECT admin_account_id, name AS operator_name,
                trunc(extract(epoch FROM now()) * 1000)::bigint AS now_ms
            FROM zg.admin_account WHERE account = 'sampleadmin';
        UPDATE zg.certification SET
            level = CASE certification_id WHEN 'pending-c' THEN '中阶'
                WHEN 'pending-e' THEN '高阶' WHEN 'draft-d' THEN '中阶' ELSE '初阶' END,
            submitted_at = CASE WHEN submitted_at IS NOT NULL THEN now_ms - 172800000 END,
            minister_id = 'a', minister_name = '组织部初审员', minister_at = now_ms - 86400000
            FROM sample_records_context;
        UPDATE zg.certification SET admin_id = admin_account_id, admin_name = operator_name,
            admin_at = now_ms - 3600000 FROM sample_records_context WHERE certification_id = 'processing-b';
        INSERT INTO zg.certification
            (certification_id, student_id, level, status, submitted_at,
                minister_id, minister_name, minister_at, admin_id, admin_name, admin_at,
                cert_url, reject_reason, rejected_by, rejected_at)
        SELECT seed.id, seed.account_id, seed.level, seed.status, now_ms - 259200000,
            'a', '组织部初审员', now_ms - 172800000, admin_account_id, operator_name, now_ms - 86400000,
            CASE WHEN seed.status = 'passed' THEN 'certificate-pdf:sample-certificate.pdf' END,
            CASE WHEN seed.status = 'rejected' THEN '请补充综合练习的验证结果。' END,
            CASE WHEN seed.status = 'rejected' THEN admin_account_id END,
            CASE WHEN seed.status = 'rejected' THEN now_ms - 86400000 END
        FROM sample_records_context CROSS JOIN (VALUES
            ('sample-certificate-c', 'c', '初阶', 'passed'),
            ('sample-certificate-d', 'd', '中阶', 'passed'),
            ('sample-cert-rejected', 'f', '卓越', 'rejected')
        ) AS seed(id, account_id, level, status);
        INSERT INTO zg.admin_certification_audit
            (certification_id, action, operator_admin_id, operator_name, from_status, to_status,
                reviewed_at_ms, reason, supplement_items)
        SELECT certification_id, 'return', admin_id, admin_name, 'minister_approved', 'rejected',
            rejected_at, reject_reason, '[{"field":"report","description":"补充综合练习的验证结果"}]'::jsonb
        FROM zg.certification WHERE certification_id = 'sample-cert-rejected';
        INSERT INTO zg.certification (certification_id, student_id, level, status, submitted_at)
        SELECT 'sample-cert-submitted', 'f', '卓越', 'submitted', now_ms - 7200000 FROM sample_records_context;
        INSERT INTO zg.certification_resubmission VALUES ('sample-cert-submitted','sample-cert-rejected','f','卓越');

        INSERT INTO zg.message
        SELECT seed.id, seed.title, seed.content, admin_account_id, now_ms - seed.age_ms
        FROM sample_records_context CROSS JOIN (VALUES
            ('msg_sample_camp', '2026 训练营开营提醒', '请在训练营页面核对分组并确认集合地点。', 7200000),
            ('msg_sample_ta', '本周助教答疑安排', '请各位助教在周五前确认答疑时间。', 86400000),
            ('msg_sample_task', '复核运营周报', '请检查本周 C 语言练习的完成情况。', 172800000),
            ('msg_sample_legacy', '学习资料整理通知', '旧版通知，没有附加任务信息。', 259200000)
        ) AS seed(id, title, content, age_ms);
        INSERT INTO zg.admin_notification_meta
        SELECT 'msg_sample_camp', 'notification', NULL::bigint, 1 FROM sample_records_context
        UNION ALL SELECT 'msg_sample_ta', 'ta_message', NULL::bigint, 0 FROM sample_records_context
        UNION ALL SELECT 'msg_sample_task', 'ta_task', now_ms + 604800000, 0 FROM sample_records_context;
        INSERT INTO zg.received_message VALUES
            ('a','msg_sample_camp',true,false), ('b','msg_sample_camp',false,false),
            ('c','msg_sample_camp',true,true), ('d','msg_sample_camp',false,false),
            ('c','msg_sample_ta',true,false), ('d','msg_sample_ta',false,false),
            ('t','msg_sample_task',false,false), ('a','msg_sample_legacy',true,false);

        UPDATE zg.badge SET name = 'C 语言学习先锋', intro = '按时完成 C 语言核心练习。' WHERE badge_id = 'badge';
        INSERT INTO zg.badge (badge_id, name, image_url, intro, type) VALUES
            ('sample-camp', '训练营贡献', 'https://example.invalid/camp.png', '参与训练营筹备与答疑。', 'activity'),
            ('sample-board', '项目实践之星', 'https://example.invalid/project.png', '完成并展示单片机项目。', 'project'),
            ('sample-retired', '往届志愿者', 'https://example.invalid/retired.png', '历史徽章。', 'activity');
        INSERT INTO zg.admin_badge_meta VALUES
            ('badge','active',1), ('sample-camp','active',1), ('sample-board','active',1),
            ('sample-retired','disabled',2);
        UPDATE zg.badge_award SET operator_id = admin_account_id FROM sample_records_context;
        INSERT INTO zg.badge_award (badge_award_id, badge_id, owner_id, awarded_at, operator_id)
        SELECT 'sample-award-' || seed.account_id, seed.badge_id, seed.account_id,
            now_ms - 86400000, admin_account_id
        FROM sample_records_context CROSS JOIN (VALUES
            ('sample-camp','c'), ('sample-board','d'), ('sample-retired','e')
        ) AS seed(badge_id, account_id);
        INSERT INTO zg.admin_badge_award_meta VALUES
            ('award','完成学习任务'), ('sample-award-c','负责训练营答疑'),
            ('sample-award-d','完成项目演示'), ('sample-award-e','参与往届活动');
        UPDATE zg.account a SET achievements.badge_ids = (
            SELECT array_agg(award.badge_award_id ORDER BY award.badge_award_id)
            FROM zg.badge_award award WHERE award.owner_id = a.account_id
        );
        DROP TABLE sample_records_context;
    """)


def seedCertificateFiles(directory: Path):
    """在启动器的独占目录写入可正常打开的单页样例证书。"""
    content = (
        b'BT /F1 28 Tf 48 760 Td (Sample Learning Certificate) Tj '
        b'/F1 13 Tf 0 -36 Td (V1.0.4 local acceptance sample) Tj ET'
    )
    objects = (
        b'<< /Type /Catalog /Pages 2 0 R >>',
        b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R '
        b'/Resources << /Font << /F1 5 0 R >> >> >>',
        b'<< /Length %d >>\nstream\n%s\nendstream' % (len(content), content),
        b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    )
    pdf = bytearray(b'%PDF-1.4\n')
    offsets = []
    for number, obj in enumerate(objects, 1):
        offsets.append(len(pdf))
        pdf.extend(b'%d 0 obj\n%s\nendobj\n' % (number, obj))
    index = len(pdf)
    pdf.extend(b'xref\n0 %d\n0000000000 65535 f \n' % (len(objects) + 1))
    for offset in offsets:
        pdf.extend(b'%010d 00000 n \n' % offset)
    pdf.extend(b'trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n' % (len(objects) + 1, index))
    (directory / SAMPLE_PDF).write_bytes(pdf)

