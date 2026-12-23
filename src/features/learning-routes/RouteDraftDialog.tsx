/**
 * @fileoverview 新建学习路线的表单弹窗，收集名称、期次、说明，并可按已有路线复制安排。
 *
 * 表单只产出 RouteContent（../learning-data/types.ts），草稿由调用方经
 * LearningRepository.saveRoute 写入；RouteManagement 与 SharedRouteManagement 共用本组件，
 * 后者传入 fixedPeriod 固定期次，要求复制后的课程改用共享课程引用。
 */

import { Alert, Button, Input, Modal, Select, Spin } from 'antd';
import { useEffect, useState } from 'react';
import type { RouteContent, RouteRecord } from '../learning-data/types';

/**
 * 收集新路线的基本信息，并按需复制一条已有路线的安排。
 *
 * 路线名称在草稿名与已发布名之间去重；指定 loadSource 时只有读取成功才能创建，
 * 读取中或失败都会禁用创建并给出重试入口。复制时重新生成阶段标识，共享期次下课程
 * 统一改为数据库引用（version 0）并清空前置关系。
 *
 * @param props 可选来源、固定期次、提交状态、服务端错误与提交回调。
 */
export default function CreateRouteDialog({
    routes,
    busy,
    fixedPeriod,
    loadSource,
    serverError,
    close,
    create,
}: {
    routes: RouteRecord[];
    busy: boolean;
    fixedPeriod?: string;
    loadSource?: (id: string, signal: AbortSignal) => Promise<RouteRecord>;
    serverError?: string;
    close: () => void;
    create: (content: RouteContent) => void;
}) {
    const [name, setName] = useState('');
    const [description, setDescription] = useState('');
    const [sourceId, setSourceId] = useState('');
    // 传入固定期次即共享版入口：期次不可编辑，复制来的课程也不能固定旧版本。
    const shared = fixedPeriod !== undefined;
    const [period, setPeriod] = useState(fixedPeriod ?? '');
    const [checked, setChecked] = useState(false);
    // 名称去空格后比较，草稿名与已发布名都算已存在的路线。
    const trimmedName = name.trim();
    const duplicate = routes.some(({ draft, published }) =>
        [draft?.name, published?.name].some((existing) => existing?.trim() === trimmedName),
    );
    // 校验结果只在提交过一次后展示，避免刚打开表单就报错。
    const error = !trimmedName ? '请填写路线名称。' : duplicate ? '路线名称已存在。' : undefined;
    // 共享期次下只列出同期次路线，避免跨期次复制课程版本。
    const sources = routes.flatMap(({ route_id, draft, published }) => {
        const source = draft ?? published;
        return source && (!shared || source.period === period)
            ? [{ value: route_id, label: '复用「' + source.name + '」的安排', source }]
            : [];
    });

    const [attempt, setAttempt] = useState(0);
    const [loaded, setLoaded] = useState<{ id: string; attempt: number; value?: RouteContent; error?: string }>();
    // 来源标识与重试次数都匹配才采用缓存，丢弃切换来源后迟到的响应。
    const selectedSource = loaded?.id === sourceId && loaded.attempt === attempt ? loaded : undefined;
    // 已选定来源但还没有结果时视为读取中，创建按钮保持禁用。
    const sourcePending = Boolean(loadSource && sourceId && !selectedSource);

    useEffect(() => {
        if (!loadSource || !sourceId) return;
        const controller = new AbortController();
        void loadSource(sourceId, controller.signal)
            .then((record) => {
                const value = record.draft ?? record.published;
                // 来源可能在读取期间被删除或改期，逐项复核后再采用，避免复制出错误内容。
                if (
                    !value ||
                    record.route_id !== sourceId ||
                    (fixedPeriod !== undefined && value.period !== fixedPeriod)
                ) {
                    throw new Error('无法读取当前期次的复用路线。');
                }
                if (!controller.signal.aborted) setLoaded({ id: sourceId, attempt, value });
            })
            .catch((cause: unknown) => {
                if (!controller.signal.aborted)
                    setLoaded({
                        id: sourceId,
                        attempt,
                        error: cause instanceof Error ? cause.message : '无法读取复用路线。',
                    });
            });
        // 依赖变化时中止在途请求，避免旧来源的结果覆盖当前选择。
        return () => controller.abort();
    }, [sourceId, loadSource, fixedPeriod, attempt]);

    /**
     * 校验输入并组装新路线的内容。
     *
     * 复用时复制来源的阶段结构但重新生成 stage_id，避免与原路线共用标识；共享期次下
     * 课程统一改为数据库引用并清空前置关系。未选择来源时给出一条空的初阶阶段。
     */
    function submit() {
        if (busy) return;
        setChecked(true);
        if (error) return;
        const source = loadSource ? selectedSource?.value : sources.find(({ value }) => value === sourceId)?.source;
        // 选了来源却没取到内容时中止，避免创建出丢失课程安排的路线。
        if (sourceId && !source) return;
        // 阶段与课程全部浅拷贝后重建，防止后续编辑污染来源路线。
        const stages = source
            ? source.stages.map((stage) => ({
                  ...stage,
                  stage_id: crypto.randomUUID(),
                  courses: stage.courses.map((course) =>
                      shared ? { ...course, version: 0, prerequisite_id: null } : { ...course },
                  ),
              }))
            : [{ stage_id: crypto.randomUUID(), level: '初阶' as const, courses: [] }];
        create({ name: trimmedName, period: period.trim(), description: description.trim(), stages });
    }

    return (
        <Modal
            open
            centered
            width={640}
            className="lr-create-modal"
            title="新增学习路线"
            cancelText="取消"
            okText="创建路线"
            okButtonProps={{ disabled: sourcePending || Boolean(sourceId && selectedSource?.error) }}
            onCancel={busy ? undefined : close}
            onOk={submit}
            keyboard={!busy}
            mask={{ closable: !busy }}
            closable={!busy}
            confirmLoading={busy}
            cancelButtonProps={{ disabled: busy }}
        >
            <form
                className="lr-create-fields"
                onSubmit={(event) => {
                    event.preventDefault();
                    submit();
                }}
            >
                {serverError && <Alert showIcon type="error" title={serverError} />}
                <label>
                    路线名称
                    <Input
                        autoFocus
                        maxLength={200}
                        disabled={busy}
                        value={name}
                        status={checked && error ? 'error' : undefined}
                        aria-invalid={Boolean(checked && error)}
                        onChange={(event) => setName(event.target.value)}
                    />
                </label>
                {checked && error && (
                    <span className="lr-create-error" role="alert">
                        {error}
                    </span>
                )}
                <label>
                    创建方式
                    <Select
                        aria-label="创建方式"
                        disabled={busy}
                        value={sourceId}
                        onChange={setSourceId}
                        options={[{ value: '', label: '新建空白路线' }, ...sources]}
                    />
                </label>
                {sourcePending && (
                    <div role="status">
                        <Spin size="small" /> 正在读取复用路线…
                    </div>
                )}
                {selectedSource?.error && (
                    <Alert
                        showIcon
                        type="error"
                        title={selectedSource.error}
                        action={
                            <Button size="small" onClick={() => setAttempt((value) => value + 1)}>
                                重试
                            </Button>
                        }
                    />
                )}
                <label>
                    适用期次
                    <Input
                        placeholder="例如：2026-01"
                        readOnly={shared}
                        disabled={busy}
                        value={period}
                        onChange={(event) => setPeriod(event.target.value)}
                    />
                </label>
                <label>
                    路线说明
                    <Input.TextArea
                        rows={4}
                        maxLength={shared ? 2000 : undefined}
                        disabled={busy}
                        value={description}
                        onChange={(event) => setDescription(event.target.value)}
                    />
                </label>
            </form>
        </Modal>
    );
}
