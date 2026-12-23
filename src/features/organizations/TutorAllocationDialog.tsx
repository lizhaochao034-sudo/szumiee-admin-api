// 提供真实数据的协会课程与训练营教室分配弹窗。
import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Modal, Space } from 'antd';

import { requestData, requestDirectoryItems } from './data';
import type { Scope, Term } from './data';

type Options = { grades: string[]; courses: Record<string, string>; rooms: Record<string, Record<string, string>> };
type Kind = 'association' | 'camp';

// @param props 预填的负责助教、关闭与保存后回读操作。
// @returns 新增或调整唯一组合分配的弹窗。
export function TutorAllocationDialog(props: {
    preset?: { owner: string; kind?: Kind; period?: string };
    close: () => void;
    onSaved: () => void;
}) {
    const [options, setOptions] = useState<Options>();
    const [terms, setTerms] = useState<Term[]>();
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [kind, setKind] = useState<Kind>(props.preset?.kind ?? 'association');
    const [period, setPeriod] = useState(props.preset?.period ?? '');
    const [target, setTarget] = useState('');
    const [owner, setOwner] = useState(props.preset?.owner ?? '');
    const presetRef = useRef({ owner: props.preset?.owner ?? '', kind: props.preset?.kind });
    const isCamp = kind === 'camp';
    const periods = isCamp ? Object.keys(options?.['rooms'] ?? {}) : (options?.['grades'] ?? []);
    const targets = (isCamp ? options?.['rooms'][period] : options?.['courses']) ?? {};
    const eligible = (terms ?? []).filter(
        (row) =>
            row['assistant_type'] !== (isCamp ? 'association' : 'camp') &&
            (isCamp ? row['camp_year'] == null || String(row['camp_year']) === period : Boolean(row['department'])),
    );

    useEffect(() => {
        const controller = new AbortController();

        void Promise.all([
            requestData<Options>('teaching-assistants/options', { signal: controller.signal }),
            requestDirectoryItems<Term>('teaching-assistants', 'assistant_id', controller.signal),
        ])
            .then(([choices, directory]) => {
                if (controller.signal.aborted) return;
                setOptions(choices);
                setTerms(directory);
                const current = directory.find((row) => row['assistant_id'] === presetRef.current.owner)?.[
                    'assignments'
                ];
                if (current) {
                    const key = presetRef.current.kind === 'camp' ? 'classroom_ids' : 'course_ids';
                    setTarget((value) => value || current[key][0] || '');
                }
            })
            .catch((error) => {
                if (!controller.signal.aborted) setError(String(error.message));
            });
        return () => controller.abort();
    }, []);

    async function submit() {
        setBusy(true);
        setError('');
        try {
            const scope = eligible.find((row) => row['assistant_id'] === owner)?.['assignments'];
            if (!scope) throw new Error('该任期的分工暂不可读，请刷新后重试');

            // #80 会整体替换四组范围。新增时保留其他分配，整组调整由分工编辑器处理。
            const merged = (values: string[], extra: string) => [...new Set([...values, extra])];
            const ranges = {
                course_ids: isCamp ? scope['course_ids'] : merged(scope['course_ids'], target),
                route_ids: scope['route_ids'],
                grades: isCamp ? scope['grades'] : merged(scope['grades'], period),
                classroom_ids: isCamp ? merged(scope['classroom_ids'], target) : scope['classroom_ids'],
            };

            if (Object.values(ranges).some((items) => items.length > 100)) {
                throw new Error('每类分配最多 100 项，请先调整现有分工');
            }

            const saved = await requestData<Scope & { assistant_id: string }>(
                'teaching-assistants/' + encodeURIComponent(owner) + '/assignments',
                {
                    method: 'PUT',
                    body: JSON.stringify({
                        ...ranges,
                        expected_revision: scope['revision'],
                        kind,
                        ...(isCamp ? { camp_year: Number(period) } : {}),
                    }),
                },
            );
            const keys = ['course_ids', 'route_ids', 'grades', 'classroom_ids'] as const;
            const isComplete = keys.every(
                (key) =>
                    saved[key]?.length === ranges[key].length && ranges[key].every((item) => saved[key].includes(item)),
            );

            if (saved['assistant_id'] !== owner || !isComplete) {
                throw new Error('保存回执与提交的分工不一致，请刷新核对');
            }

            props.onSaved();
        } catch (error) {
            setError(String(error instanceof Error ? error.message : error));
        } finally {
            setBusy(false);
        }
    }

    return (
        <Modal
            open
            width={720}
            className="tutor-assignment-dialog"
            title={props.preset ? '调整助教分配' : '新增助教分配'}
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
                        disabled={!period || !target || !owner}
                        onClick={() => void submit()}
                    >
                        保存并核对
                    </Button>
                </Space>
            }
        >
            <p className="tutor-assignment-note">协会按负责年级与正式课程安排，训练营按营期年份与教室安排。</p>
            <fieldset className="tutor-assignment-grid demo-tutor-form" disabled={busy}>
                <label>
                    分配类型
                    <select
                        value={kind}
                        onChange={(event) => {
                            setKind(event.target.value as Kind);
                            setPeriod('');
                            setTarget('');
                            setOwner('');
                        }}
                    >
                        <option value="association">深大协会</option>
                        <option value="camp">卓工训练营</option>
                    </select>
                </label>
                <label>
                    {isCamp ? '营期年份' : '负责年级'}
                    <select
                        value={period}
                        onChange={(event) => {
                            setPeriod(event.target.value);
                            if (isCamp) {
                                setTarget('');
                                setOwner('');
                            }
                        }}
                    >
                        <option value="">请选择</option>
                        {periods.map((value) => (
                            <option key={value}>{value}</option>
                        ))}
                    </select>
                </label>
                <label>
                    {isCamp ? '训练营教室' : '正式已发布课程'}
                    <select value={target} onChange={(event) => setTarget(event.target.value)}>
                        <option value="">请选择</option>
                        {Object.entries(targets).map(([id, name]) => (
                            <option key={id} value={id}>
                                {name}
                            </option>
                        ))}
                    </select>
                </label>
                <label>
                    负责助教
                    <select value={owner} onChange={(event) => setOwner(event.target.value)}>
                        <option value="">请选择在任助教</option>
                        {eligible.map((row) => (
                            <option key={row['assistant_id']} value={row['assistant_id']}>
                                {row['name']} · {row['username'] ?? row['account_id']}
                            </option>
                        ))}
                    </select>
                </label>
            </fieldset>
            {error && <Alert type="error" title={error} />}
        </Modal>
    );
}
