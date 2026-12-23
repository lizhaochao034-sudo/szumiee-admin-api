// 以勾选清单直接编辑助教分工，保存时按本次勾选整体替换。
import { useEffect, useState } from 'react';
import { Alert, Button, Checkbox, Modal, Select, Space } from 'antd';

import { requestData } from './data';
import type { Scope, Term } from './data';

type Options = { grades: string[]; courses: Record<string, string>; rooms: Record<string, Record<string, string>> };
type Kind = 'association' | 'camp';

const emptyScope: Scope = { revision: '', course_ids: [], route_ids: [], grades: [], classroom_ids: [] };

// 任期没有任命类别时按现有分工推断，避免把训练营任期当成协会任期编辑。
// @param term 带分工的任期。
// @returns 协会或训练营。
function kindOf(term: Term): Kind {
    const scope = term['assignments'] ?? emptyScope;
    if (term['assistant_type']) return term['assistant_type'];
    if (term['title'] === '训练营助教') return 'camp';
    if (term['title'] === '协会助教') return 'association';
    return scope['classroom_ids'].length > 0 && scope['course_ids'].length === 0 ? 'camp' : 'association';
}

// 勾选结果与保存回执比较，忽略顺序。
// @param left 提交的标识。
// @param right 回读的标识。
// @returns 两个集合是否一致。
const sameSet = (left: string[], right: string[]) =>
    [...left].sort().join('\u0000') === [...right].sort().join('\u0000');

// @param props 待调整的任期、关闭与保存后回读操作。
// @returns 勾选式分工编辑弹窗。
export function TutorScopeEditor(props: { term: Term; close: () => void; onSaved: () => void }) {
    const scope = props.term['assignments'] ?? emptyScope;
    const originalKind = kindOf(props.term);
    const [kind, setKind] = useState<Kind>(originalKind);
    const camp = kind === 'camp';
    const switching = kind !== originalKind;
    const [options, setOptions] = useState<Options>();
    const [period, setPeriod] = useState(props.term['camp_year'] ? String(props.term['camp_year']) : '');
    const [grades, setGrades] = useState<string[]>(scope['grades']);
    const [courses, setCourses] = useState<string[]>(scope['course_ids']);
    const [rooms, setRooms] = useState<string[]>(scope['classroom_ids']);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    // 切换分配类型时清空旧类型专属的勾选，避免把协会或训练营范围带到另一类。
    // @param next 选中的分配类型。
    function changeKind(next: Kind) {
        if (next === kind) return;
        setKind(next);
        setError('');
        setGrades([]);
        setCourses([]);
        setRooms([]);
        setPeriod(next === 'camp' && props.term['camp_year'] ? String(props.term['camp_year']) : '');
    }

    useEffect(() => {
        const controller = new AbortController();

        void requestData<Options>('teaching-assistants/options', { signal: controller.signal })
            .then((choices) => {
                if (!controller.signal.aborted) setOptions(choices);
            })
            .catch((cause) => {
                if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : '可选项读取失败');
            });
        return () => controller.abort();
    }, []);

    const listedCourses = options?.['courses'] ?? {};
    const listedRooms = options?.['rooms'][period] ?? {};
    const years = [
        ...new Set([
            ...Object.keys(options?.['rooms'] ?? {}),
            ...(props.term['camp_year'] ? [String(props.term['camp_year'])] : []),
        ]),
    ].sort();
    const courseChoices = Object.entries({ ...listedCourses, ...(scope['course_names'] ?? {}) }).map(
        ([id, name]) => [id, listedCourses[id] ? name : name + '（当前）'] as const,
    );
    const roomChoices = Object.entries({ ...listedRooms, ...(scope['classroom_names'] ?? {}) }).map(
        ([id, name]) => [id, listedRooms[id] ? name : name + '（当前）'] as const,
    );
    const gradeChoices = [...new Set([...(options?.['grades'] ?? []), ...scope['grades']])];

    async function submit() {
        setBusy(true);
        setError('');
        try {
            // 切换类型时旧类型的范围不再回传，交给后端按新类型清空并重写。
            const body = camp
                ? {
                      course_ids: switching ? [] : scope['course_ids'],
                      route_ids: switching ? [] : scope['route_ids'],
                      grades: switching ? [] : scope['grades'],
                      classroom_ids: rooms,
                      expected_revision: scope['revision'],
                      kind,
                      camp_year: Number(period),
                  }
                : {
                      course_ids: courses,
                      route_ids: switching ? [] : scope['route_ids'],
                      grades,
                      classroom_ids: switching ? [] : scope['classroom_ids'],
                      expected_revision: scope['revision'],
                      kind,
                  };
            const saved = await requestData<Scope>(
                'teaching-assistants/' + encodeURIComponent(props.term['assistant_id']) + '/assignments',
                { method: 'PUT', body: JSON.stringify(body) },
            );
            const matched = camp
                ? sameSet(saved['classroom_ids'], rooms)
                : sameSet(saved['course_ids'], courses) && sameSet(saved['grades'], grades);
            if (!matched) throw new Error('保存后核对未发现该分工，请刷新后重试');
            props.onSaved();
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : '保存失败，请刷新后重试');
        } finally {
            setBusy(false);
        }
    }

    return (
        <Modal
            open
            width={720}
            className="tutor-assignment-dialog"
            title="调整助教分配"
            onCancel={props.close}
            closable={!busy}
            maskClosable={!busy}
            keyboard={!busy}
            footer={
                <Space>
                    <Button disabled={busy} onClick={props.close}>
                        取消
                    </Button>
                    <Button
                        type="primary"
                        loading={busy}
                        disabled={busy || !options || (camp && !period)}
                        onClick={() => void submit()}
                    >
                        保存
                    </Button>
                </Space>
            }
        >
            <p className="tutor-assignment-note">勾选即代表调整后的完整分工；一项都不勾选时保存为「待分配」。</p>
            <div className="tutor-assignment-fixed">
                <label>
                    <small>分配类型</small>
                    <Select
                        aria-label="分配类型"
                        value={kind}
                        disabled={busy}
                        style={{ width: 180 }}
                        onChange={(value) => changeKind(value as Kind)}
                        options={[
                            { value: 'association', label: '深大协会' },
                            { value: 'camp', label: '卓工训练营' },
                        ]}
                    />
                </label>
                <div>
                    <small>负责助教</small>
                    <strong>
                        {props.term['name']} · {props.term['username'] ?? props.term['account_id']}
                    </strong>
                </div>
            </div>
            {switching && (
                <Alert
                    type="warning"
                    title={
                        camp
                            ? '切换为卓工训练营助教：保存后将清空原有协会年级与课程分工，请重新勾选教室。'
                            : '切换为深大协会助教：保存后将清空原有训练营教室与营期年份，请重新勾选年级与课程。'
                    }
                />
            )}
            {camp ? (
                <div className="tutor-assignment-picks">
                    <label className="tutor-assignment-period">
                        营期年份
                        <Select
                            aria-label="营期年份"
                            value={period || undefined}
                            placeholder="请选择营期年份"
                            style={{ width: 200 }}
                            onChange={setPeriod}
                            disabled={busy}
                            options={years.map((value) => ({ value, label: value + '年' }))}
                        />
                    </label>
                    <fieldset className="tutor-assignment-checkboxes" disabled={busy}>
                        <legend>训练营教室</legend>
                        <Checkbox.Group value={rooms} onChange={(values) => setRooms(values.map(String))}>
                            {roomChoices.map(([id, name]) => (
                                <Checkbox key={id} value={id}>
                                    {name}
                                </Checkbox>
                            ))}
                        </Checkbox.Group>
                    </fieldset>
                </div>
            ) : (
                <div className="tutor-assignment-picks">
                    <fieldset className="tutor-assignment-checkboxes" disabled={busy}>
                        <legend>负责年级</legend>
                        <Checkbox.Group value={grades} onChange={(values) => setGrades(values.map(String))}>
                            {gradeChoices.map((grade) => (
                                <Checkbox key={grade} value={grade}>
                                    {grade}
                                </Checkbox>
                            ))}
                        </Checkbox.Group>
                    </fieldset>
                    <fieldset className="tutor-assignment-checkboxes" disabled={busy}>
                        <legend>正式已发布课程</legend>
                        <Checkbox.Group value={courses} onChange={(values) => setCourses(values.map(String))}>
                            {courseChoices.map(([id, name]) => (
                                <Checkbox key={id} value={id}>
                                    {name}
                                </Checkbox>
                            ))}
                        </Checkbox.Group>
                    </fieldset>
                </div>
            )}
            {error && <Alert type="error" title={error} />}
        </Modal>
    );
}
