// 提供基于正式发布课程与教室目录的助教分工弹窗。
import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Input, Modal } from 'antd';
import { requestData, type Page, type Scope, type Term } from './data';

type Kind = 'association' | 'camp';
export type AllocationTarget = { kind: Kind; id: string };
type Choice = { value: string; label: string };
type Course = { course_id: string; status: string };
type Version = Course & { name: string };
type Room = { classroom_id: string; name: string };
const fields = { course_ids: '课程', grades: '年级', classroom_ids: '教室', route_ids: '学习路线' } as const;
const keys = Object.keys(fields) as (keyof typeof fields)[];

async function readChoices(kind: Kind, signal: AbortSignal): Promise<Choice[]> {
    if (kind === 'camp') {
        const result = await requestData<{ items: Room[] }>('seating/classrooms', { signal });

        return result['items'].map((item) => ({ value: item['classroom_id'], label: item['name'] }));
    }

    const choices = new Map<string, Choice>();
    let offset: number | null = 0;

    while (offset !== null) {
        const page: Page<Course> = await requestData('learning/courses?limit=100&offset=' + offset, { signal });
        const courses = page['items'].filter((item) => item['status'] !== 'archived');

        // 课程摘要不是发布凭证，逐门核对最新正式版本，并限制查询并发数。
        for (let index = 0; index < courses.length; index += 4) {
            const releases = await Promise.all(
                courses.slice(index, index + 4).map(async (course) => {
                    const id = course['course_id'];
                    const path = 'learning/courses/' + encodeURIComponent(id) + '/versions?limit=1';
                    const result = await requestData<Page<Version>>(path, { signal });

                    return result['items'].find((item) => item['course_id'] === id && item['status'] === 'published');
                }),
            );

            for (const release of releases) {
                if (!release) continue;
                const id = release['course_id'];

                choices.set(id, { value: id, label: release['name'] });
            }
        }

        offset = page['next_offset'];
    }

    return [...choices.values()];
}

function matchType(term: Term, kind: Kind) {
    return kind === 'camp' ? term['title'] !== '协会助教' : term['title'] !== '训练营助教';
}

function mergeChoice(values: string[], selected: string, replace: boolean, original?: string) {
    const removed = replace ? (original ?? (values.length === 1 ? values[0] : undefined)) : undefined;

    return [...new Set([...values.filter((value) => value !== removed), selected])];
}

function scopeRows(scope: Omit<Scope, 'revision'>) {
    return keys.map((key) => (
        <p key={key}>
            {fields[key]}：{scope[key].join('、') || '无'}
        </p>
    ));
}

// @param props 当前页有完整分工的在任助教、固定调整目标和保存回调。
// @returns 新增或调整助教分工的弹窗。
export function TutorAssignmentDialog(props: {
    terms: Term[];
    initialId: string;
    close: () => void;
    onSaved: () => void;
    allocation?: AllocationTarget;
}) {
    const initial = props.terms.find((item) => item['assistant_id'] === props.initialId);
    const isAdjusting = Boolean(initial);
    const allocation = props['allocation'];
    const [kind, setKind] = useState<Kind>(
        allocation?.['kind'] ?? (initial?.['title'] === '训练营助教' ? 'camp' : 'association'),
    );
    const [termId, setTermId] = useState(props.initialId);
    const [grade, setGrade] = useState(initial?.['assignments']?.['grades'][0] || '');
    const [target, setTarget] = useState(
        allocation?.['id'] || initial?.['assignments']?.[kind === 'camp' ? 'classroom_ids' : 'course_ids'][0] || '',
    );
    const [catalog, setCatalog] = useState<{ items?: Choice[]; error?: string }>({});
    const [version, refresh] = useState(0);
    const [isReviewing, setReviewing] = useState(false);
    const [isBusy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [receipt, setReceipt] = useState<Scope>();
    const [hasReplacement, setReplacement] = useState(false);
    const lock = useRef(false);
    const isCamp = kind === 'camp';
    const terms = props.terms.filter((item) => item['assignments'] && matchType(item, kind));
    const term = terms.find((item) => item['assistant_id'] === termId);
    const scope = term?.['assignments'];
    const field = isCamp ? 'classroom_ids' : 'course_ids';
    const next = scope
        ? {
              course_ids: scope['course_ids'],
              grades: scope['grades'],
              classroom_ids: scope['classroom_ids'],
              route_ids: scope['route_ids'],
              [field]: mergeChoice(scope[field], target, hasReplacement, allocation?.['id']),
              ...(!isCamp && { grades: mergeChoice(scope['grades'], grade.trim(), hasReplacement && !allocation) }),
          }
        : undefined;
    const isValid =
        !!next &&
        !!catalog.items?.some((item) => item['value'] === target) &&
        (isCamp || !!grade.trim()) &&
        keys.every((key) => next[key].length <= 100) &&
        keys.some(
            (key) =>
                next[key].length !== scope?.[key].length || next[key].some((value) => !scope?.[key].includes(value)),
        );

    useEffect(() => {
        const controller = new AbortController();

        readChoices(kind, controller.signal)
            .then((items) => {
                if (!controller.signal.aborted) setCatalog({ items });
            })
            .catch((cause) => {
                if (!controller.signal.aborted) setCatalog({ error: String(cause.message) });
            });

        return () => controller.abort();
    }, [kind, version]);

    function changeKind(value: Kind) {
        if (kind === value) return;
        const newField = value === 'camp' ? 'classroom_ids' : 'course_ids';

        setKind(value);
        setReplacement(false);
        setCatalog({});
        setTarget(initial?.['assignments']?.[newField][0] || '');
        if (term && !matchType(term, value)) setTermId('');
    }

    async function save() {
        if (lock.current || !scope || !next || (!isValid && !receipt)) return;
        lock.current = true;
        setBusy(true);
        setError('');
        const id = encodeURIComponent(termId);
        let saved = receipt;

        try {
            if (!saved) {
                saved = await requestData<Scope>('teaching-assistants/' + id + '/assignments', {
                    method: 'PUT',
                    body: JSON.stringify({ ...next, expected_revision: scope['revision'] }),
                });
                setReceipt(saved);
            }

            const savedScope = saved;
            const result = await requestData<Page<Term>>('teaching-assistants?state=active&assistant_id=' + id);
            const found = result['items'].find((item) => item['assistant_id'] === termId)?.['assignments'];

            if (
                !found ||
                found['revision'] !== savedScope['revision'] ||
                keys.some(
                    (key) =>
                        found[key].length !== savedScope[key].length ||
                        found[key].some((value) => !savedScope[key].includes(value)),
                )
            ) {
                throw new Error('目录中的版本或分工与回执不同。');
            }

            props.onSaved();
        } catch (cause) {
            const message = cause instanceof Error ? cause.message : '分工接口暂不可用';

            setError(saved ? '已收到保存回执，目录核对未完成。' + message : message);
        } finally {
            lock.current = false;
            setBusy(false);
        }
    }

    const title = isReviewing ? '核对助教分工' : isAdjusting ? '调整助教分配' : '新增助教分配';
    const targetLabel = isCamp ? '训练营教室' : '正式已发布课程';

    return (
        <Modal
            open
            centered
            width={850}
            className="tutor-assignment-dialog"
            title={title}
            onCancel={() => {
                if (!isBusy) props.close();
            }}
            footer={
                <>
                    <Button
                        disabled={isBusy}
                        onClick={() => {
                            if (isReviewing && !receipt) {
                                setReviewing(false);
                                setError('');
                            } else props.close();
                        }}
                    >
                        {isReviewing && !receipt ? '返回修改' : '取消'}
                    </Button>
                    <Button
                        type="primary"
                        loading={isBusy}
                        disabled={!isValid && !receipt}
                        onClick={() => {
                            if (isReviewing) void save();
                            else setReviewing(true);
                        }}
                    >
                        {receipt ? '重新核对' : isReviewing ? '确认提交' : '保存并核对'}
                    </Button>
                </>
            }
        >
            {isReviewing && next ? (
                <section>
                    <p>
                        {term?.['name']} · {term?.['account_id']}
                    </p>
                    {scopeRows(next)}
                    {error && <Alert type="error" title={error} />}
                </section>
            ) : (
                <>
                    <p className="tutor-assignment-note">
                        协会按负责年级与正式课程安排。训练营按教室安排。确认后统一生效。
                    </p>
                    <div className="tutor-assignment-grid">
                        <label>
                            分配类型
                            <select
                                value={kind}
                                disabled={Boolean(allocation)}
                                onChange={(event) => changeKind(event.target.value as Kind)}
                            >
                                <option value="association" disabled={initial?.['title'] === '训练营助教'}>
                                    深大协会
                                </option>
                                <option value="camp" disabled={initial?.['title'] === '协会助教'}>
                                    卓工训练营
                                </option>
                            </select>
                        </label>
                        {!isCamp && (
                            <label>
                                负责年级 *
                                <Input
                                    value={grade}
                                    maxLength={256}
                                    onChange={(event) => setGrade(event.target.value)}
                                    placeholder="填写成员档案中的年级"
                                />
                            </label>
                        )}
                        <label>
                            {targetLabel} *
                            <select
                                value={target}
                                disabled={!catalog.items?.length}
                                onChange={(event) => setTarget(event.target.value)}
                            >
                                <option value="">
                                    {catalog.error ? '目录暂不可用' : catalog.items ? '请选择' : '正在读取…'}
                                </option>
                                {target && !catalog.items?.some((item) => item['value'] === target) && (
                                    <option value={target} disabled>
                                        {target}（既有分工）
                                    </option>
                                )}
                                {catalog.items?.map((item) => (
                                    <option value={item['value']} key={item['value']}>
                                        {item['label']}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label>
                            负责助教
                            <select
                                value={termId}
                                disabled={isAdjusting}
                                onChange={(event) => setTermId(event.target.value)}
                            >
                                <option value="">{terms.length ? '选择本页在任助教' : '本页暂无可分配助教'}</option>
                                {terms.map((item) => (
                                    <option value={item['assistant_id']} key={item['assistant_id']}>
                                        {item['name']} · {item['account_id']}
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>
                    {catalog.error && (
                        <Alert
                            type="warning"
                            title={targetLabel + '目录暂不可用'}
                            description={catalog.error}
                            action={
                                <Button
                                    onClick={() => {
                                        setCatalog({});
                                        refresh((value) => value + 1);
                                    }}
                                >
                                    重试
                                </Button>
                            }
                        />
                    )}
                    {catalog.items?.length === 0 && <p>暂无可选{targetLabel}</p>}
                    {!isCamp && <p className="tutor-assignment-note">年级按成员档案原值填写，提交时由系统校验。</p>}
                    {isAdjusting &&
                        scope &&
                        (allocation || scope[field].length === 1 || (!isCamp && scope['grades'].length === 1)) && (
                            <label className="tutor-assignment-replace">
                                <input
                                    type="checkbox"
                                    checked={hasReplacement}
                                    onChange={(event) => setReplacement(event.target.checked)}
                                />
                                {allocation ? '仅替换所选分配' : '替换已有的单项范围'}
                            </label>
                        )}
                    {scope && (
                        <details className="tutor-assignment-current">
                            <summary>查看现有分工</summary>
                            {scopeRows(scope)}
                            {allocation ? (
                                <p>本次调整：{allocation['id']}。其余分工保留。</p>
                            ) : (
                                isAdjusting && <p>已有多项的范围会保留原值，并添加本次选择。</p>
                            )}
                        </details>
                    )}
                </>
            )}
        </Modal>
    );
}
