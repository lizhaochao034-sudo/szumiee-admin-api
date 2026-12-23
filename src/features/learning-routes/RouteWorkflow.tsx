// 在当前学习路线内执行带版本的归档、错配登记和只读规则试算。
import type { RouteRecord } from '../learning-data/types';
import { sharedRoutePublication, type SharedStudentAssignment } from '../learning-data/sharedRoutePublication';
import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Checkbox, Input, InputNumber, Modal, Space } from 'antd';
import { requestData } from '../organizations/data';

export type WorkflowMode = 'preview' | 'feedback' | 'archive';
type Rule = {
    key: string;
    route: string;
    schools: string;
    excluded: string;
    priority: number;
    fallback: boolean;
};
type Match = { student_id: string; result: string; selected_key: string | null; matching_keys: string[] };
const names = { preview: '发布路线匹配检查', feedback: '记录错配反馈', archive: '删除整条学习路线' };
const outcomes: Record<string, string> = {
    matched: '规则命中',
    manual_review: '待人工核实',
    defaulted: '默认路线',
    excluded: '已排除',
    no_match: '无匹配',
    not_student: '非在任学员',
    not_found: '账号不存在',
};

function splitIds(value: string) {
    return value
        .split(/[,，\n]/)
        .map((item) => item.trim())
        .filter(Boolean);
}

function makeRule(index: number, id = ''): Rule {
    return { key: '规则' + index, route: id, schools: '', excluded: '', priority: 1, fallback: false };
}

// @param props 当前路线与进入弹窗时的版本。
// @returns 操作表单和服务端逐人结果。
export default function RouteWorkflow(props: {
    mode: WorkflowMode;
    id: string;
    name: string;
    stamp?: string;
    canFeedback: boolean;
    directory?: SharedStudentAssignment[];
    routes: RouteRecord[];
    close: () => void;
}) {
    const [stamp] = useState(props.stamp);
    const [students, setStudents] = useState('');
    const [reason, setReason] = useState('');
    const [rules, setRules] = useState([makeRule(1, props.id)]);
    const [items, setItems] = useState<Match[]>();
    const [notice, setNotice] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const lock = useRef(false);

    const preview = props.mode === 'preview';
    const archive = props.mode === 'archive';
    const [expanded, setExpanded] = useState(false);
    const [feedback, setFeedback] = useState(false);
    const [members, setMembers] = useState<SharedStudentAssignment[]>();
    const [lookupError, setLookupError] = useState(false);
    useEffect(() => {
        if (!preview) return;
        const controller = new AbortController();
        sharedRoutePublication
            .searchStudents('', controller.signal)
            .then((list) => {
                if (!controller.signal.aborted) setMembers(list);
            })
            .catch(() => {
                if (!controller.signal.aborted) setLookupError(true);
            });
        return () => controller.abort();
    }, [preview]);
    // 匹配和反馈接口接收内部 ID，名单同时提供登录账号。
    const directory = members ?? props.directory ?? [];
    const byAccount = new Map(directory.map((person) => [person.account, person.student_id]));
    const knownIds = new Set(directory.map((person) => person.student_id));
    const resolveId = (value: string) => (knownIds.has(value) ? value : (byAccount.get(value) ?? value));
    const ids = splitIds(students).map(resolveId);
    const blocked = archive
        ? !stamp || !reason.trim()
        : preview
          ? !ids.length ||
            ids.length > 500 ||
            new Set(ids).size !== ids.length ||
            rules.some((r) => !r.key.trim() || (!r.fallback && !splitIds(r.schools).length)) ||
            new Set(rules.map((r) => r.key.trim())).size !== rules.length ||
            rules.filter((r) => r.fallback).length > 1
          : ids.length !== 1 || !reason.trim();
    function updateRule(index: number, values: Partial<Rule>) {
        setRules(rules.map((r, i) => (i === index ? { ...r, ...values } : r)));
        setItems(undefined);
    }
    async function submitWorkflow() {
        if (lock.current || blocked) return;
        lock.current = true;
        setBusy(true);
        setError('');
        setItems(undefined);
        try {
            const path = archive
                ? 'routes/' + encodeURIComponent(props.id) + '/archive'
                : preview
                  ? 'route-matches/preview'
                  : 'route-match-feedback';
            const body = archive
                ? { expected_updated_at: stamp, reason: reason.trim() }
                : preview
                  ? {
                        student_ids: ids,
                        candidates: rules.map((r) => ({
                            key: r.key.trim(),
                            route_id: r.route.trim() || null,
                            schools: r.fallback ? [] : splitIds(r.schools),
                            excluded_student_ids: splitIds(r.excluded).map(resolveId),
                            priority: r.priority,
                            is_default: r.fallback,
                        })),
                    }
                  : { student_id: ids[0], route_id: props.id, reason: reason.trim() };
            const saved = await requestData<{ items: Match[]; feedback_id: string; archived_at: string }>(
                'learning/' + path,
                { method: 'POST', body: JSON.stringify(body) },
            );
            if (preview) {
                setItems(saved.items);
                setExpanded(false);
            } else setNotice(archive ? '已归档 · ' + saved.archived_at : '反馈已登记 · ' + saved.feedback_id);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : '读取失败，请核对服务端状态');
        } finally {
            lock.current = false;
            setBusy(false);
        }
    }
    function closeWorkflow() {
        if (busy) return;
        if (archive && notice) window.location.reload();
        else props.close();
    }
    return (
        <Modal
            title={names[props.mode]}
            open
            width={preview ? 900 : 520}
            className="lr-workflow"
            onCancel={closeWorkflow}
            footer={
                <Space>
                    <Button onClick={closeWorkflow} disabled={busy}>
                        {archive ? (notice ? '重新读取目录' : '取消') : '关闭'}
                    </Button>
                    {preview && (
                        <Button
                            className="lr-feedback"
                            disabled={!props.canFeedback || busy || (!members && !lookupError)}
                            onClick={() => setFeedback(true)}
                        >
                            记录错配反馈
                        </Button>
                    )}
                    {(!preview || expanded) && (
                        <Button
                            type="primary"
                            className={archive ? 'admin-remove-solid' : undefined}
                            danger={archive}
                            loading={busy}
                            disabled={
                                (preview && !members && !lookupError) ||
                                blocked ||
                                Boolean(notice) ||
                                error.startsWith('409')
                            }
                            onClick={submitWorkflow}
                        >
                            {preview ? '运行试算' : archive ? '确认删除路线' : '提交反馈'}
                        </Button>
                    )}
                </Space>
            }
        >
            <strong>{props.name}</strong>
            {archive && (
                <>
                    <p>删除采用归档方式，路线将从正常路线列表中移除。</p>
                    <ul>
                        <li>保留已发布快照及历史名单。</li>
                        <li>不删除课程库中的独立课程及资料。</li>
                    </ul>
                </>
            )}
            {preview && (
                <>
                    <p>名单显示当前分配。展开规则并输入学员账号可试算匹配结果，不会修改名单。</p>
                    {lookupError && <Alert type="warning" title="名单暂不可用，请使用学员内部 ID 试算或反馈。" />}
                    <button
                        type="button"
                        className="lr-trial"
                        aria-expanded={expanded}
                        onClick={() => setExpanded(!expanded)}
                    >
                        {expanded ? '收起' : '展开'}试算账号与候选规则
                    </button>
                </>
            )}
            <div hidden={preview && !expanded} className={preview ? 'lr-check-fields' : 'lr-reason'}>
                {!archive && (
                    <label>
                        {preview ? '样本学员账号（逗号或换行分隔）' : '错配学员账号'}
                        <Input.TextArea
                            aria-label="学员账号"
                            value={students}
                            disabled={busy || Boolean(notice)}
                            onChange={(e) => {
                                setStudents(e.target.value);
                                setItems(undefined);
                            }}
                        />
                    </label>
                )}
                {!preview && (
                    <label>
                        {archive ? '归档原因' : '反馈原因'}
                        <Input.TextArea
                            aria-label="原因"
                            maxLength={1000}
                            disabled={busy || Boolean(notice)}
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                        />
                    </label>
                )}
                {preview && (
                    <fieldset disabled={busy}>
                        <legend>候选路线规则</legend>
                        {rules.map((r, i) => (
                            <section key={i}>
                                <label>
                                    候选标识
                                    <Input value={r.key} onChange={(e) => updateRule(i, { key: e.target.value })} />
                                </label>
                                <label>
                                    路线 ID（可空）
                                    <Input value={r.route} onChange={(e) => updateRule(i, { route: e.target.value })} />
                                </label>
                                <label>
                                    院校
                                    <Input
                                        aria-label="匹配院校"
                                        value={r.schools}
                                        disabled={r.fallback}
                                        onChange={(e) => updateRule(i, { schools: e.target.value })}
                                    />
                                </label>
                                <label>
                                    排除学员
                                    <Input
                                        value={r.excluded}
                                        onChange={(e) => updateRule(i, { excluded: e.target.value })}
                                    />
                                </label>
                                <label>
                                    优先级
                                    <InputNumber
                                        min={0}
                                        max={10000}
                                        precision={0}
                                        value={r.priority}
                                        onChange={(value) => updateRule(i, { priority: value ?? 0 })}
                                    />
                                </label>
                                <Checkbox
                                    checked={r.fallback}
                                    onChange={(e) => updateRule(i, { fallback: e.target.checked })}
                                >
                                    默认路线
                                </Checkbox>
                                <Button
                                    data-admin-remove
                                    disabled={rules.length === 1}
                                    onClick={() => {
                                        setRules(rules.filter((_, j) => i !== j));
                                        setItems(undefined);
                                    }}
                                >
                                    移除候选
                                </Button>
                            </section>
                        ))}
                        <Button
                            disabled={rules.length >= 30}
                            onClick={() => {
                                setRules([...rules, makeRule(rules.length + 1)]);
                                setItems(undefined);
                            }}
                        >
                            添加候选
                        </Button>
                    </fieldset>
                )}
            </div>
            {error && (
                <Alert
                    type="error"
                    title={error}
                    description={error.startsWith('409') ? '请重新读取路线与版本。' : undefined}
                    action={
                        error.startsWith('409') && <Button onClick={() => window.location.reload()}>刷新路线</Button>
                    }
                />
            )}
            {notice && <Alert type="success" title={notice} />}
            {preview && (
                <>
                    <MatchList
                        members={members}
                        items={items}
                        rules={rules}
                        routes={props.routes}
                        failed={lookupError}
                    />
                    {feedback && props.canFeedback && (
                        <RouteWorkflow
                            {...props}
                            mode="feedback"
                            directory={members}
                            close={() => setFeedback(false)}
                        />
                    )}
                </>
            )}
        </Modal>
    );
}

// 将试算的候选键映射为路线名称，未试算时只展示实际分配。
function MatchList({
    members,
    items,
    rules,
    routes,
    failed,
}: {
    members?: SharedStudentAssignment[];
    items?: Match[];
    rules: Rule[];
    routes: RouteRecord[];
    failed: boolean;
}) {
    const byId = new Map(members?.map((person) => [person.student_id, person]));
    const names = new Map(
        routes.map((route) => [route.route_id, route.draft?.name || route.published?.name || route.route_id]),
    );
    const candidates = new Map(rules.map((r) => [r.key.trim(), r.route.trim()]));
    const rows =
        items?.map((match) => {
            const person = byId.get(match.student_id);
            const id = match.selected_key ? candidates.get(match.selected_key) : null;
            return {
                person,
                id: match.student_id,
                route: id ? names.get(id) || id : match.selected_key,
                result: outcomes[match.result] || match.result,
                detail: match.matching_keys.join('、'),
            };
        }) ??
        members?.map((person) => ({
            person,
            id: person.student_id,
            route: person.route_name || person.route_id,
            result: '未试算',
            detail: '',
        }));
    return (
        <div className="lr-match-table">
            <table>
                <thead>
                    <tr>
                        <th>姓名</th>
                        <th>学校</th>
                        <th>路线</th>
                        <th>检查结果</th>
                    </tr>
                </thead>
                <tbody>
                    {rows?.map((row) => (
                        <tr key={row.id}>
                            <td>
                                {row.person?.name || row.id}
                                <small>{row.person?.account || ''}</small>
                            </td>
                            <td>{row.person?.school || '—'}</td>
                            <td>{row.route || '—'}</td>
                            <td>
                                {row.result}
                                {row.detail && <small>命中 {row.detail}</small>}
                            </td>
                        </tr>
                    ))}
                    {!rows?.length && (
                        <tr>
                            <td colSpan={4}>{failed ? '暂无名单' : rows ? '暂无记录' : '正在读取名单…'}</td>
                        </tr>
                    )}
                </tbody>
            </table>
        </div>
    );
}
