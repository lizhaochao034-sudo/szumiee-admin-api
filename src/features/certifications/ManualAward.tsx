// 选择有效学员，逐人核对当前等级和正式证书，并提交整批授级。
import { Button, Modal } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { sameFetch } from '../../shared/http/client';
import { CERT, LEVELS, query, request, type Page, useRead } from './data';
import { Pager, Status } from './panels';

const BATCH = '/api/auth/' + CERT + 'manual-awards/batch';
const MAX_STUDENTS = 50;
const ACTIVE_STUDENTS = { identity: 'student', training_status: 'active' };
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type Candidate = {
    account_id: string;
    username: string;
    name: string;
    school: string | null;
    roles: string[];
    training_status: string | null;
};
type AwardBody = { level: string; evidence: string; items: { account_id: string; certificate_id: string | null }[] };
type PreviewItem = { account_id: string; eligible: boolean; message: string | null };
type ReceiptItem = { account_id: string; certificate_id: string | null; level: string; status: string };
type AwardError = { accountId: string | null; message: string };
type CurrentLevel = { level: string | null } | { error: string };

function isActiveStudent(student: Candidate) {
    return student['training_status'] === 'active' && student['roles'].includes('student');
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object';
}

async function postBatch(path: string, body: AwardBody & { idempotency_key?: string }, status: number) {
    const response = await sameFetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const json: unknown = await response.json().catch(() => null);

    if (response.status === 401) window.location.assign('/login');
    if (response.status !== status) {
        const detail = isRecord(json) ? json['detail'] : null;
        const accountId = isRecord(detail) && typeof detail['account_id'] === 'string' ? detail['account_id'] : null;
        const reason = isRecord(detail) ? detail['message'] : detail;
        const message = typeof reason === 'string' ? reason : '接口未返回预期结果，请核对后重试';

        return { error: { accountId, message: response.status + ' · ' + message } };
    }

    return { items: isRecord(json) && Array.isArray(json['items']) ? (json['items'] as unknown[]) : [] };
}

function isPreviewItem(item: unknown): item is PreviewItem {
    return (
        isRecord(item) &&
        typeof item['account_id'] === 'string' &&
        typeof item['eligible'] === 'boolean' &&
        (item['message'] === null || typeof item['message'] === 'string')
    );
}

function isReceiptItem(item: unknown): item is ReceiptItem {
    return (
        isRecord(item) &&
        typeof item['account_id'] === 'string' &&
        typeof item['level'] === 'string' &&
        typeof item['status'] === 'string' &&
        (item['certificate_id'] === null || typeof item['certificate_id'] === 'string')
    );
}

async function readCurrentLevel(account: string, signal: AbortSignal): Promise<CurrentLevel> {
    try {
        const response = await request('members/' + encodeURIComponent(account), undefined, 'GET', signal);
        const member = (await response.json()) as Candidate & { engineer_level: string | null };
        const level = member['engineer_level'];

        if (member['account_id'] !== account || (level !== null && typeof level !== 'string')) {
            return { error: '当前等级数据不完整' };
        }

        return isActiveStudent(member) ? { level } : { error: '学员已不符合有效在训条件' };
    } catch {
        return { error: '读取学员当前等级失败' };
    }
}

// 成员列表没有院校聚合接口，按页收集有效候选的院校。
async function readSchools(signal: AbortSignal) {
    const schools = new Set<string>();
    let offset = 0;

    for (;;) {
        const params = new URLSearchParams({ ...ACTIVE_STUDENTS, limit: '100', offset: String(offset) });
        const response = await request('members?' + params, undefined, 'GET', signal);
        const page = (await response.json()) as Page<Candidate>;

        for (const member of page['items']) {
            if (isActiveStudent(member) && member['school']) schools.add(member['school']);
        }

        const next = page['next_offset'];

        if (next === null) return [...schools].sort((left, right) => left.localeCompare(right, 'zh-CN'));
        if (!Number.isInteger(next) || next <= offset) throw new Error('院校名单分页无效');
        offset = next;
    }
}

// @param props 弹窗状态、关闭及成功后回读操作。
// @returns 两步操作弹窗及可逐人核对的授级回执。
export function ManualAward(props: { open: boolean; close: () => void; onGranted: () => void }) {
    const [schoolOptions, setSchoolOptions] = useState<string[]>([]);
    const [schoolState, setSchoolState] = useState<'loading' | 'ready' | 'error'>('loading');
    const [candidateGrades, setCandidateGrades] = useState(new Map<string, CurrentLevel>());
    const [search, setSearch] = useState('');
    const [school, setSchool] = useState('');
    const [offset, setOffset] = useState(0);
    const [revision, refresh] = useState(0);
    const [selected, setSelected] = useState<Candidate[]>([]);
    const [level, setLevel] = useState('');
    const [evidence, setEvidence] = useState('');
    const [isReview, setReview] = useState(false);
    const [certificates, setCertificates] = useState(new Map<string, string>());
    const [current, setCurrent] = useState(new Map<string, CurrentLevel>());
    const [detailAttempt, retryDetails] = useState(0);
    const [checked, setChecked] = useState(new Map<string, PreviewItem>());
    const [acknowledged, setAcknowledged] = useState(false);
    const [busy, setBusy] = useState<'preview' | 'submit' | null>(null);
    const [error, setError] = useState<AwardError | null>(null);
    const [receipts, setReceipts] = useState<ReceiptItem[]>([]);
    const lock = useRef(false);
    const key = useRef({ payload: '', id: '' });
    const isOpen = props['open'];
    const list = useRead<Page<Candidate>>(
        isOpen && !isReview
            ? 'members' +
                  query(
                      {
                          ...ACTIVE_STUDENTS,
                          q: search,
                          school,
                      },
                      offset,
                  )
            : null,
        revision,
    );
    const candidatePage = list['data'];
    const candidates = candidatePage?.['items'].filter(isActiveStudent) ?? [];
    const showCandidates = isOpen && !isReview;

    useEffect(() => {
        if (!isOpen) return;
        const controller = new AbortController();

        void readSchools(controller.signal)
            .then((schools) => {
                if (!controller.signal.aborted) {
                    setSchoolOptions(schools);
                    setSchoolState('ready');
                }
            })
            .catch(() => {
                if (!controller.signal.aborted) setSchoolState('error');
            });
        return () => controller.abort();
    }, [isOpen, revision]);

    useEffect(() => {
        if (!showCandidates || !candidatePage) return;
        const controller = new AbortController();

        for (const student of candidatePage['items'].filter(isActiveStudent)) {
            const account = student['account_id'];

            void readCurrentLevel(account, controller.signal).then((result) => {
                if (!controller.signal.aborted)
                    setCandidateGrades((previous) => new Map(previous).set(account, result));
            });
        }

        return () => controller.abort();
    }, [showCandidates, candidatePage]);

    useEffect(() => {
        if (!isOpen || !isReview) return;
        const controller = new AbortController();

        for (const student of selected) {
            const account = student['account_id'];

            void readCurrentLevel(account, controller.signal).then((result) => {
                if (!controller.signal.aborted) setCurrent((previous) => new Map(previous).set(account, result));
            });
        }

        return () => controller.abort();
    }, [isOpen, isReview, selected, detailAttempt]);

    const body: AwardBody = {
        level,
        evidence: evidence.trim(),
        items: selected.map((student) => {
            const account = student['account_id'];

            return { account_id: account, certificate_id: certificates.get(account)?.trim().toLowerCase() || null };
        }),
    };
    const canReview = selected.length > 0 && !!level;
    const hasInvalidCertificate = body['items'].some((item) =>
        item['certificate_id'] ? !UUID.test(item['certificate_id']) : false,
    );
    const hasAllCertificates = body['items'].every((item) => item['certificate_id'] !== null);
    const hasDetailError = [...current.values()].some((detail) => 'error' in detail);
    const hasResults = canReview && selected.every((student) => current.has(student['account_id']));
    const canVerify = hasResults && !!body['evidence'] && !hasDetailError && !hasInvalidCertificate;
    const allEligible =
        canVerify &&
        hasAllCertificates &&
        selected.every((student) => checked.get(student['account_id'])?.['eligible']);

    function invalidatePreview() {
        setChecked(new Map());
        setAcknowledged(false);
        setError(null);
    }

    function close() {
        invalidatePreview();
        setReview(false);
        setCurrent(new Map());
        setSelected([]);
        setCertificates(new Map());
        setSearch('');
        setSchool('');
        setSchoolOptions([]);
        setSchoolState('loading');
        setCandidateGrades(new Map());
        setOffset(0);
        setLevel('');
        setEvidence('');
        props['close']();
    }

    function toggleStudent(student: Candidate, isSelected: boolean) {
        const account = student['account_id'];

        setSelected((previous) =>
            isSelected
                ? previous.length < MAX_STUDENTS && !previous.some((s) => s['account_id'] === account)
                    ? [...previous, student]
                    : previous
                : previous.filter((s) => s['account_id'] !== account),
        );
        if (!isSelected)
            setCertificates((previous) => {
                const next = new Map(previous);

                next.delete(account);
                return next;
            });
    }

    function enterReview() {
        setReceipts([]);
        setCurrent(new Map());
        invalidatePreview();
        setReview(true);
    }

    async function runBatch(operation: 'preview' | 'submit') {
        const isPreview = operation === 'preview';

        if (lock.current || (isPreview ? !canVerify : !allEligible || !acknowledged)) return;
        lock.current = true;
        setBusy(operation);
        invalidatePreview();

        try {
            if (isPreview) {
                const result = await postBatch(BATCH + '/preview', body, 200);

                if (result['error']) {
                    setError(result['error']);
                    return;
                }

                const items = result['items'].filter(isPreviewItem);
                const checks = new Map<string, PreviewItem>();

                for (const item of body['items']) {
                    const matches = items.filter((row) => row['account_id'] === item['account_id']);
                    const account = item['account_id'];

                    checks.set(
                        account,
                        matches.length === 1
                            ? matches[0]
                            : {
                                  account_id: account,
                                  eligible: false,
                                  message: '该学员的核验结果缺失或重复',
                              },
                    );
                }

                setChecked(checks);
            } else {
                const payload = JSON.stringify(body);

                if (key.current['payload'] !== payload) key.current = { payload, id: crypto.randomUUID() };
                const result = await postBatch(BATCH, { ...body, idempotency_key: key.current['id'] }, 201);

                if (result['error']) {
                    setError(result['error']);
                    return;
                }

                const awarded = result['items'].filter(isReceiptItem);
                const items = body['items']
                    .map((item) =>
                        awarded.find(
                            (row) =>
                                row['account_id'] === item['account_id'] &&
                                row['certificate_id'] === item['certificate_id'] &&
                                row['level'] === body['level'],
                        ),
                    )
                    .filter((item) => item !== undefined);

                if (items.length !== body['items'].length || items.length !== awarded.length) {
                    setError({ accountId: null, message: '授级回执不完整，请先核对授级结果' });
                    return;
                }

                setReceipts(items);
                key.current = { payload: '', id: '' };
                close();
                props['onGranted']();
            }
        } catch {
            setError({
                accountId: null,
                message: isPreview ? '核验请求失败，请重试' : '提交结果未知，请先核对授级结果',
            });
        } finally {
            lock.current = false;
            setBusy(null);
        }
    }

    const footer = isReview
        ? [
              <Button
                  key="back"
                  disabled={!!busy}
                  onClick={() => {
                      invalidatePreview();
                      setReview(false);
                  }}
              >
                  返回修改
              </Button>,
              <Button
                  key="confirm"
                  type="primary"
                  loading={busy === 'submit'}
                  disabled={!!busy || !allEligible || !acknowledged}
                  onClick={() => void runBatch('submit')}
              >
                  确认授级
              </Button>,
          ]
        : [
              <Button key="cancel" onClick={close} autoInsertSpace={false}>
                  取消
              </Button>,
              <Button key="review" type="primary" disabled={!canReview} onClick={enterReview}>
                  二次核对对象与等级
              </Button>,
          ];

    return (
        <>
            {!isOpen && receipts.length > 0 && (
                <section aria-label="授级回执">
                    <p role="status">已为 {receipts.length} 名学员授级</p>
                    <ul>
                        {receipts.map((item) => (
                            <li key={item['account_id']}>
                                {item['account_id']} · {item['level']} · {item['certificate_id'] || '无证书'}
                            </li>
                        ))}
                    </ul>
                </section>
            )}
            <Modal
                open={isOpen}
                centered
                width={isReview ? 880 : 720}
                className={isReview ? 'cert-manual-modal' : 'cert-manual-modal cert-manual-picker'}
                title={isReview ? '二次核对对象与等级' : '非审核授级'}
                maskClosable={false}
                keyboard={!busy}
                closable={!busy}
                onCancel={close}
                footer={footer}
            >
                {!isReview ? (
                    <div className="cert-manual-form">
                        <p className="cert-manual-note">
                            管理员可直接授予所选工程师等级（含跨级），不受课程或阶段进度及普通审核限制。
                            请核对学员与等级。课程进度、章节学习记录和普通审核记录不受影响。
                        </p>
                        <div className="cert-manual-filters">
                            <input
                                aria-label="姓名或账号"
                                placeholder="搜索姓名或账号"
                                value={search}
                                maxLength={120}
                                onChange={(event) => {
                                    setSearch(event.target.value);
                                    setOffset(0);
                                }}
                            />
                            <select
                                aria-label="学校"
                                value={school}
                                onChange={(event) => {
                                    setSchool(event.target.value);
                                    setOffset(0);
                                }}
                            >
                                <option value="">全部学校</option>
                                {school && !schoolOptions.includes(school) && <option>{school}</option>}
                                {schoolOptions.map((name) => (
                                    <option key={name}>{name}</option>
                                ))}
                            </select>
                        </div>
                        {schoolState === 'error' && (
                            <div className="cert-manual-school-error" role="status">
                                学校选项加载失败。
                                <Button
                                    type="link"
                                    size="small"
                                    onClick={() => {
                                        setSchoolState('loading');
                                        refresh((n) => n + 1);
                                    }}
                                >
                                    重试
                                </Button>
                            </div>
                        )}
                        <Status
                            ready={!!list.data}
                            error={list.error}
                            empty={!candidates.length}
                            refresh={() => refresh((n) => n + 1)}
                        />
                        {!!candidates.length && (
                            <ul className="cert-manual-list" aria-label="在训学员候选">
                                {candidates.map((student) => {
                                    const account = student['account_id'];
                                    const isSelected = selected.some((row) => row['account_id'] === account);
                                    const detail = candidateGrades.get(account);
                                    const grade = !detail
                                        ? '读取中…'
                                        : 'level' in detail
                                          ? detail['level'] || '无'
                                          : '暂不可用';

                                    return (
                                        <li key={account}>
                                            <label>
                                                <input
                                                    type="checkbox"
                                                    aria-label={'选择学员 ' + account}
                                                    checked={isSelected}
                                                    disabled={!isSelected && selected.length >= MAX_STUDENTS}
                                                    onChange={(event) => toggleStudent(student, event.target.checked)}
                                                />
                                                <span className="cert-manual-candidate">
                                                    <strong>
                                                        {student['name']} · {student['username']}
                                                    </strong>
                                                    <small>
                                                        {student['school'] || '未登记学校'} · 已获：{grade}
                                                    </small>
                                                </span>
                                            </label>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                        {(offset > 0 || candidatePage?.['next_offset'] != null) && (
                            <Pager offset={offset} next={candidatePage?.['next_offset']} change={setOffset} />
                        )}
                        <div className="cert-manual-selected" aria-live="polite">
                            已选 {selected.length} 人
                        </div>
                        {selected.length > 0 && (
                            <details>
                                <summary>查看已选学员</summary>
                                <ul className="cert-manual-list" aria-label="已选学员">
                                    {selected.map((student) => (
                                        <li key={student['account_id']}>
                                            <span>
                                                {student['name']} · {student['account_id']}
                                            </span>
                                            <Button
                                                data-admin-remove
                                                size="small"
                                                aria-label={'移除学员 ' + student['account_id']}
                                                onClick={() => toggleStudent(student, false)}
                                            >
                                                移除
                                            </Button>
                                        </li>
                                    ))}
                                </ul>
                            </details>
                        )}
                        <label>
                            授予等级
                            <select value={level} onChange={(event) => setLevel(event.target.value)}>
                                <option value="">请选择共同等级</option>
                                {LEVELS.map((rank) => (
                                    <option key={rank}>{rank}</option>
                                ))}
                            </select>
                        </label>
                    </div>
                ) : (
                    <div className="cert-manual-form">
                        <label>
                            授级证据
                            <textarea
                                required
                                disabled={!!busy}
                                maxLength={1000}
                                value={evidence}
                                placeholder="必填，适用于本批学员"
                                onChange={(event) => {
                                    setEvidence(event.target.value);
                                    invalidatePreview();
                                }}
                            />
                        </label>
                        <div className="cert-manual-table">
                            <table aria-label="逐人核对学员与证书">
                                <thead>
                                    <tr>
                                        <th>学员</th>
                                        <th>当前等级</th>
                                        <th>授予等级</th>
                                        <th>正式证书 UUID</th>
                                        <th>核验结果</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {selected.map((student) => {
                                        const account = student['account_id'];
                                        const detail = current.get(account);
                                        const check = checked.get(account);
                                        const certificate = certificates.get(account) ?? '';
                                        const invalid = !!certificate.trim() && !UUID.test(certificate.trim());
                                        const failure = error?.['accountId'] === account ? error['message'] : null;
                                        const match = certificate.trim() ? '证书匹配' : '缺少正式证书 UUID';

                                        return (
                                            <tr key={account}>
                                                <th scope="row">
                                                    {student['name']}
                                                    <small>{account}</small>
                                                </th>
                                                <td>
                                                    {!detail
                                                        ? '读取中…'
                                                        : 'level' in detail
                                                          ? detail['level'] || '未授级'
                                                          : '不可用'}
                                                </td>
                                                <td>{level}</td>
                                                <td>
                                                    <input
                                                        aria-label={'正式证书 UUID（' + account + '）'}
                                                        value={certificate}
                                                        disabled={!!busy}
                                                        aria-invalid={invalid}
                                                        required
                                                        placeholder="必填"
                                                        onChange={(event) => {
                                                            setCertificates((previous) =>
                                                                new Map(previous).set(account, event.target.value),
                                                            );
                                                            invalidatePreview();
                                                        }}
                                                    />
                                                    {invalid && <small>证书 UUID 格式无效</small>}
                                                </td>
                                                <td>
                                                    {failure ||
                                                        (detail && 'error' in detail
                                                            ? detail['error']
                                                            : check
                                                              ? check['eligible']
                                                                  ? match
                                                                  : check['message'] || '该学员未通过核验'
                                                              : '待核验')}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                        {hasDetailError && (
                            <Button
                                disabled={!!busy}
                                onClick={() => {
                                    setCurrent(new Map());
                                    invalidatePreview();
                                    retryDetails((attempt) => attempt + 1);
                                }}
                            >
                                重新读取当前等级
                            </Button>
                        )}
                        <div>
                            <Button
                                loading={busy === 'preview'}
                                disabled={!!busy || !canVerify}
                                onClick={() => void runBatch('preview')}
                            >
                                核验证书与资格
                            </Button>
                        </div>
                        <label className="cert-manual-ack">
                            <input
                                type="checkbox"
                                checked={acknowledged}
                                disabled={!!busy || !allEligible}
                                onChange={(event) => setAcknowledged(event.target.checked)}
                            />{' '}
                            我已核对对象与等级，并确认授权
                        </label>
                        {error && (
                            <p role="alert">
                                {error['accountId'] ? error['accountId'] + ' · ' : ''}
                                {error['message']}
                            </p>
                        )}
                    </div>
                )}
            </Modal>
        </>
    );
}
