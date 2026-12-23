/**
 * @fileoverview 共享路线的适用成员名单弹窗：搜索成员、暂存增删、确认跨路线转入并处理版本冲突。
 *
 * 读写全部经 ../learning-data/sharedRoutePublication.ts（读取名单、搜索成员、保存名单）；
 * 保存时携带名单 revision 与新增学员的原始归属，由服务端做并发校验，冲突后要求重新读取
 * 名单再核对。保存成功把服务端返回的名单回传外层 SharedRouteManagement。
 */

import { Alert, Button, Empty, Input, Modal, Select, Space, Spin, Table, Tag, Typography } from 'antd';
import { useEffect, useRef, useState } from 'react';
import {
    MAX_ROUTE_RECIPIENTS,
    sharedRoutePublication,
    type SharedRouteRecipients,
    type SharedStudentAssignment,
} from '../learning-data/sharedRoutePublication';

/**
 * 取成员当前归属路线的展示名称。
 *
 * 服务端只保证 route_id 存在，名称可能缺失，此时回退为标识，避免确认表出现空白单元格。
 *
 * @param student 包含当前分配路线的成员记录。
 * @returns 路线名称，缺失时为路线标识。
 */
function assignmentName(student: SharedStudentAssignment) {
    return student.route_name || student.route_id;
}

const emptyFilters = { school: '', grade: '', department: '', identity: '' };

const identityLabels: Record<string, string> = {
    student: '学员',
    lecturer: '讲师',
    ta: '助教',
    department_head: '部长',
    department_officer: '部门干事',
    camp_leader: '组长',
    mgmt: '管理成员',
};

function identityLabel(value: string) {
    return identityLabels[value] ?? value;
}

/**
 * 维护共享路线的适用成员名单。
 *
 * 增删先暂存在本地，保存时用名单版本和新增学员的原始归属做并发校验；把学员从其他路线
 * 转入会先切到确认视图。保存成功后回传服务端名单并关闭弹窗，失败则禁止继续编辑，
 * 直到重新读取名单。
 *
 * @param props 路线标识与名称、关闭回调以及服务端名单回传回调。
 */
export default function SharedRouteRecipientsDialog({
    canWrite,
    routeId,
    routeName,
    onClose,
    onRead,
}: {
    canWrite: boolean;
    routeId: string;
    routeName: string;
    onClose: () => void;
    onRead: (state: SharedRouteRecipients, message?: string) => void;
}) {
    const [query, setQuery] = useState('');
    const [result, setResult] = useState<{ query: string; students?: SharedStudentAssignment[]; error?: string }>();
    const [base, setBase] = useState<SharedRouteRecipients>();
    const [additions, setAdditions] = useState<SharedStudentAssignment[]>([]);
    const [removedIds, setRemovedIds] = useState<string[]>([]);
    const [confirmTransfers, setConfirmTransfers] = useState(false);
    const [error, setError] = useState<string>();
    const [saving, setSaving] = useState(false);
    const [loading, setLoading] = useState(true);
    const [needsReload, setNeedsReload] = useState(false);
    const [reload, setReload] = useState(0);
    const [searchRevision, setSearchRevision] = useState(0);
    const [filters, setFilters] = useState(emptyFilters);
    const search = query.trim();
    // 只有搜索词与当前关键词一致的结果才可用，避免旧关键词的响应串台。
    // 没有候选搜索权限时沿用原错误区，避免发送必定被拒绝的请求。
    const current: typeof result = !canWrite
        ? { query: search, error: '当前管理员无权搜索学员账号' }
        : result?.query === search
          ? result
          : undefined;
    const baseIds = new Set(base?.students.map(({ student_id }) => student_id));
    const pendingById = new Map(additions.map((student) => [student.student_id, student]));
    // 已选名单 = 原名单剔除待删除项 + 待添加项，保持原有顺序。
    const selected = [
        ...(base?.students.filter(({ student_id }) => !removedIds.includes(student_id)) ?? []),
        ...additions,
    ];
    const selectedIds = new Set(selected.map(({ student_id }) => student_id));
    // 有任何增删即视为未保存，保存按钮据此启用。
    const dirty = additions.length > 0 || removedIds.length > 0;
    // 只有发布过的名单才带发布时间，跨路线转入要求路线已发布。
    const live = Boolean(base?.published_at);
    // 已在名单中的学员不算转入，只有新增学员可能来自其他路线。
    const transfers = additions.filter(isTransfer);
    // 需要重读名单时禁用编辑，避免在缺少最新版本的情况下继续修改。
    const editsDisabled = saving || needsReload;
    const remaining = MAX_ROUTE_RECIPIENTS - selectedIds.size;
    const atLimit = remaining <= 0;
    const allCandidates = current?.students ?? [];
    const filterOptions = [
        ['school', '学校', allCandidates.map((student) => student['school'] || '未填写学校')],
        ['grade', '年级', allCandidates.map((student) => student['grade'] || '未填写年级')],
        [
            'department',
            '部门',
            allCandidates.flatMap((student) => [
                student['department'] || '未填写部门',
                ...(student['camp_departments'] ?? []),
            ]),
        ],
        ['identity', '身份', allCandidates.flatMap((student) => student['identities'] ?? [])],
    ] as const;
    const candidates = allCandidates.filter(
        (student) =>
            (!filters.school || (student.school || '未填写学校') === filters.school) &&
            (!filters.grade || (student.grade || '未填写年级') === filters.grade) &&
            (!filters['department'] ||
                (student['department'] || '未填写部门') === filters['department'] ||
                (student['camp_departments'] ?? []).includes(filters['department'])) &&
            (!filters.identity || (student.identities ?? []).includes(filters.identity)),
    );
    const addable = candidates.filter(
        (student) =>
            !selectedIds.has(student.student_id) && (baseIds.has(student.student_id) || live || !isTransfer(student)),
    );
    const exceedsLimit = addable.length > remaining;
    const blockBatch = editsDisabled || !addable.length || exceedsLimit;
    const removable = candidates.filter((student) => selectedIds.has(student.student_id));
    const lock = useRef(false);
    // 用 ref 转发最新的 onRead，避免回调变化重跑名单读取。
    const readCallback = useRef(onRead);

    useEffect(() => {
        readCallback.current = onRead;
    }, [onRead]);
    // 路线变化或重读计数变化时重新拉取名单，卸载即取消在途请求。
    useEffect(() => {
        const controller = new AbortController();
        // 读取结果同时写入基线并通知外层，弹窗与工作区共用同一份名单。
        void sharedRoutePublication
            .getRecipients(routeId, controller.signal)
            .then((state) => {
                if (controller.signal.aborted) return;
                setBase(state);
                setLoading(false);
                readCallback.current(state);
            })
            .catch((cause: unknown) => {
                if (controller.signal.aborted) return;
                setError(cause instanceof Error ? cause.message : '无法读取已保存名单。');
                setLoading(false);
            });
        return () => controller.abort();
    }, [routeId, reload]);

    useEffect(() => {
        // 候选搜索要求路线写权限，普通只读账号只请求现有名单。
        if (!canWrite) return;

        const controller = new AbortController();
        // 250ms 防抖，避免逐字输入触发大量请求。
        const timer = window.setTimeout(() => {
            void sharedRoutePublication
                .searchStudents(search, controller.signal)
                .then((students) => {
                    if (!controller.signal.aborted) setResult({ query: search, students });
                })
                .catch((cause: unknown) => {
                    if (!controller.signal.aborted)
                        setResult({ query: search, error: cause instanceof Error ? cause.message : '无法搜索学员。' });
                });
        }, 250);
        // 关键词变化时清除定时器并取消在途请求，丢弃迟到的搜索结果。
        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [search, searchRevision, canWrite]);

    /**
     * 丢弃暂存名单并重新读取服务端状态。
     *
     * 有本地改动时先征得确认；同时重置搜索与重试计数，保证名单与搜索结果都基于最新版本。
     */
    function reloadRecipients() {
        if (dirty && !window.confirm('重新读取将放弃本次名单修改。继续？')) return;
        setBase(undefined);
        setAdditions([]);
        setRemovedIds([]);
        setResult(undefined);
        setSearchRevision((value) => value + 1);
        setError(undefined);
        setNeedsReload(false);
        setLoading(true);
        setReload((value) => value + 1);
    }

    /**
     * 判断候选学员是否会从其他路线转入。
     *
     * 已分配给当前路线或尚未分配的学员都不算转入。
     *
     * @param student 带当前归属的候选学员。
     * @returns 学员已归属其他路线时为真。
     */
    function isTransfer(student: SharedStudentAssignment) {
        return student.route_id !== null && student.route_id !== routeId;
    }

    /**
     * 把候选学员纳入待保存名单。
     *
     * 恢复原名单中的学员只撤销删除标记；未发布的路线暂不允许跨路线转入。
     *
     * @param student 要加入的学员及选择时看到的归属。
     */
    function select(student: SharedStudentAssignment) {
        const id = student.student_id;
        if (!canWrite || editsDisabled || atLimit || selectedIds.has(id)) return;
        if (baseIds.has(id)) {
            setRemovedIds((ids) => ids.filter((removedId) => removedId !== id));
        } else if (live || !isTransfer(student)) {
            setAdditions((list) => (list.some(({ student_id }) => student_id === id) ? list : [...list, student]));
        }
    }

    /**
     * 将学员从待保存名单中移除。
     *
     * 原名单中的学员只打删除标记，新增学员直接撤销加入，撤销后与服务端状态一致。
     *
     * @param id 要移除的学员标识。
     */
    function remove(id: string) {
        if (!canWrite || editsDisabled) return;
        if (baseIds.has(id)) setRemovedIds((ids) => (ids.includes(id) ? ids : [...ids, id]));
        else setAdditions((list) => list.filter(({ student_id }) => student_id !== id));
    }

    /**
     * 提交选定名单并处理版本冲突。
     *
     * 有跨路线转入时先切到确认视图，确认后才真正提交；请求携带名单版本和新增学员的原始归属。
     * 失败时清空确认状态并要求重新读取名单。
     *
     * @returns 保存流程结束后的 Promise；需要二次确认时提前返回。
     */
    async function save() {
        // 没有基线、没有改动或正处于不可编辑状态时不提交。
        if (!canWrite || editsDisabled || !base || !dirty || loading || lock.current || remaining < 0) return;
        if (transfers.length > 0) {
            if (!live) return;
            // 未发布的路线不能接收其他路线转入的学员。
            if (!confirmTransfers) {
                setConfirmTransfers(true);
                return;
            }
        }
        lock.current = true;
        setSaving(true);
        setError(undefined);
        try {
            // 用加入名单时看到的归属做并发校验，不以之后的搜索结果覆盖。
            const expectedAssignments = Object.fromEntries(
                additions.map(({ student_id, route_id }) => [student_id, route_id]),
            );
            const state = await sharedRoutePublication.saveRecipients(
                routeId,
                [...selectedIds],
                base.revision,
                expectedAssignments,
            );
            onRead(state, '适用成员名单已保存。');
            onClose();
        } catch (cause) {
            setConfirmTransfers(false);
            // 冲突或失败后禁止继续编辑，直到用户重新读取名单。
            setNeedsReload(true);
            setError(cause instanceof Error ? cause.message : '无法保存名单，请重新读取后核对。');
        } finally {
            lock.current = false;
            setSaving(false);
        }
    }

    return (
        <Modal
            open
            centered
            width={1040}
            className="lr-recipient-modal"
            title={confirmTransfers ? '确认转入成员' : '适用成员'}
            cancelText={confirmTransfers ? '返回名单' : '取消'}
            okText={confirmTransfers ? '确认转入并保存' : '保存名单'}
            onCancel={saving ? undefined : confirmTransfers ? () => setConfirmTransfers(false) : onClose}
            onOk={() => void save()}
            confirmLoading={saving}
            closable={!saving}
            keyboard={!saving}
            mask={{ closable: false }}
            cancelButtonProps={{ disabled: saving }}
            okButtonProps={{
                className: 'admin-primary-gradient',
                disabled: !dirty || loading || editsDisabled || remaining < 0 || (!live && transfers.length > 0),
            }}
        >
            {confirmTransfers ? (
                <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                    <Alert
                        showIcon
                        type="warning"
                        title={
                            <>
                                保存后，以下 {transfers.length} 名学员将从原路线名单移出，改为访问「
                                {routeName || '未命名路线'}
                                」的已发布内容。原路线如已发布，学员将失去其访问权限。已有学习进度记录会保留。
                            </>
                        }
                    />
                    {/* 改派确认表逐行显示学员与原路线，供提交前核对。 */}
                    <Table
                        size="small"
                        rowKey="student_id"
                        pagination={false}
                        scroll={{ y: 240, x: 420 }}
                        dataSource={transfers}
                        columns={[
                            { title: '姓名', dataIndex: 'name' },
                            { title: '账号', dataIndex: 'account' },
                            { title: '转出路线', render: (_, student) => assignmentName(student) },
                        ]}
                    />
                </Space>
            ) : (
                <Space orientation="vertical" size="middle" style={{ width: '100%' }}>
                    <Typography.Text strong>{routeName}</Typography.Text>
                    {loading && <Spin />}
                    {error && (
                        <Alert
                            showIcon
                            type="error"
                            title={error}
                            action={
                                <Button disabled={saving} size="small" onClick={reloadRecipients}>
                                    重新读取名单
                                </Button>
                            }
                        />
                    )}
                    {base && (
                        <>
                            <Input
                                allowClear
                                value={query}
                                disabled={editsDisabled}
                                aria-label="按姓名或账号搜索成员"
                                placeholder="按姓名或账号搜索成员"
                                onChange={(event) => {
                                    // 换了关键词就丢弃旧结果，表格回到加载态。
                                    if (event.target.value.trim() !== search) setResult(undefined);
                                    setQuery(event.target.value);
                                }}
                            />
                            <>
                                {current?.students && (
                                    <>
                                        <div className="lr-recipient-filters" aria-label="成员筛选">
                                            {filterOptions.map(([key, label, values]) => (
                                                <label key={key}>
                                                    <span>{label}</span>
                                                    <Select
                                                        allowClear
                                                        showSearch
                                                        optionFilterProp="label"
                                                        size="small"
                                                        value={filters[key] || undefined}
                                                        placeholder={'全部' + label}
                                                        aria-label={label + '筛选'}
                                                        options={[...new Set(values)]
                                                            .sort((a, b) => a.localeCompare(b, 'zh-CN'))
                                                            .map((value) => ({
                                                                value,
                                                                label:
                                                                    key === 'identity' ? identityLabel(value) : value,
                                                            }))}
                                                        onChange={(value) =>
                                                            setFilters((previous) => ({
                                                                ...previous,
                                                                [key]: value || '',
                                                            }))
                                                        }
                                                    />
                                                </label>
                                            ))}
                                            <Button
                                                size="small"
                                                type="link"
                                                disabled={!Object.values(filters).some(Boolean)}
                                                onClick={() => setFilters(emptyFilters)}
                                            >
                                                清除筛选
                                            </Button>
                                        </div>
                                        <Space wrap>
                                            <Button
                                                disabled={blockBatch}
                                                onClick={() => {
                                                    if (!exceedsLimit) addable.forEach(select);
                                                }}
                                            >
                                                指定当前筛选结果 · {addable.length} 人
                                            </Button>
                                            <Button
                                                data-admin-remove
                                                disabled={editsDisabled || removable.length === 0}
                                                onClick={() => {
                                                    removable.forEach(({ student_id }) => remove(student_id));
                                                }}
                                            >
                                                移出当前筛选结果 · {removable.length} 人
                                            </Button>
                                        </Space>
                                    </>
                                )}
                                {current?.error ? (
                                    <Alert
                                        showIcon
                                        type="error"
                                        title={current.error}
                                        action={
                                            <Button
                                                size="small"
                                                onClick={() => {
                                                    setResult(undefined);
                                                    setSearchRevision((value) => value + 1);
                                                }}
                                            >
                                                重试搜索
                                            </Button>
                                        }
                                    />
                                ) : (
                                    <Table
                                        size="small"
                                        rowKey="student_id"
                                        pagination={false}
                                        scroll={{ y: 260, x: 860 }}
                                        loading={!current}
                                        dataSource={current?.students ?? []}
                                        locale={{ emptyText: '未找到符合条件的学员' }}
                                        columns={[
                                            // 搜索结果列按学员绑定、路线归属和发布状态决定单元格及添加动作。
                                            {
                                                title: '成员',
                                                render: (_, student) => (
                                                    <>
                                                        {student.name}
                                                        {student.linked === false && (
                                                            <div>
                                                                <Typography.Text type="secondary">
                                                                    服务平台账号待绑定
                                                                </Typography.Text>
                                                            </div>
                                                        )}
                                                    </>
                                                ),
                                            },
                                            { title: '账号', dataIndex: 'account' },
                                            { title: '学校', render: (_, student) => student.school || '未填写' },
                                            { title: '年级', render: (_, student) => student.grade || '未填写' },
                                            { title: '部门', render: (_, student) => student.department || '未填写' },
                                            {
                                                title: '身份',
                                                render: (_, student) => (
                                                    <Space size={[0, 4]} wrap>
                                                        {(student.identities ?? []).map((identity) => (
                                                            <Tag key={identity} color="purple">
                                                                {identityLabel(identity)}
                                                            </Tag>
                                                        ))}
                                                    </Space>
                                                ),
                                            },
                                            {
                                                title: '当前路线',
                                                render: (_, student) => {
                                                    if (student.route_id === null) return '未分配';
                                                    return student.route_id === routeId
                                                        ? '本路线'
                                                        : assignmentName(student);
                                                },
                                            },
                                            {
                                                title: '操作',
                                                width: 112,
                                                render: (_, student) => {
                                                    const id = student.student_id;
                                                    const transfer = isTransfer(student) && !baseIds.has(id);
                                                    const blocked = transfer && !live;
                                                    const label = selectedIds.has(id)
                                                        ? '已选'
                                                        : blocked
                                                          ? '发布后可转入'
                                                          : transfer
                                                            ? '转入'
                                                            : '添加';
                                                    return (
                                                        <Button
                                                            size="small"
                                                            disabled={
                                                                editsDisabled ||
                                                                atLimit ||
                                                                selectedIds.has(id) ||
                                                                blocked
                                                            }
                                                            aria-label={
                                                                label + ' ' + student.name + ' ' + student.account
                                                            }
                                                            onClick={() => select(student)}
                                                        >
                                                            {label}
                                                        </Button>
                                                    );
                                                },
                                            },
                                        ]}
                                    />
                                )}
                            </>
                            <div role="status" aria-label="名单变动预览">
                                <Typography.Text strong>已选成员 · {selected.length} 人</Typography.Text>
                                {dirty && (
                                    <div>
                                        已保存 {base.students.length} 人 · 待新增 {additions.length - transfers.length}{' '}
                                        人{' · 待转入 '}
                                        {transfers.length} 人 · 待移出 {removedIds.length} 人
                                    </div>
                                )}
                            </div>
                            <Table
                                size="small"
                                rowKey="student_id"
                                pagination={false}
                                scroll={{ y: 200, x: 740 }}
                                dataSource={selected}
                                locale={{
                                    emptyText: (
                                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚未选择学员" />
                                    ),
                                }}
                                columns={[
                                    // 已选名单列区分原有、待添加和待转入，并提供移出动作。
                                    {
                                        title: '姓名',
                                        render: (_, student) => (
                                            <>
                                                {student.name}
                                                {student.linked === false && (
                                                    <div>
                                                        <Typography.Text type="secondary">
                                                            服务平台账号待绑定
                                                        </Typography.Text>
                                                    </div>
                                                )}
                                            </>
                                        ),
                                    },
                                    { title: '账号', dataIndex: 'account' },
                                    { title: '学校', render: (_, student) => student.school || '未填写' },
                                    { title: '年级', render: (_, student) => student.grade || '未填写' },
                                    {
                                        title: '身份',
                                        render: (_, student) => (
                                            <Space size={[0, 4]} wrap>
                                                {(student.identities ?? []).map((identity) => (
                                                    <Tag key={identity} color="purple">
                                                        {identityLabel(identity)}
                                                    </Tag>
                                                ))}
                                            </Space>
                                        ),
                                    },
                                    {
                                        title: '名单状态',
                                        render: (_, student) => {
                                            const pending = pendingById.get(student.student_id);
                                            if (!pending) return '已在本路线';
                                            return isTransfer(pending)
                                                ? '待从「' + assignmentName(pending) + '」转入'
                                                : '待添加';
                                        },
                                    },
                                    {
                                        title: '操作',
                                        width: 92,
                                        render: (_, student) => (
                                            <Button
                                                data-admin-remove
                                                type="link"
                                                danger
                                                size="small"
                                                disabled={editsDisabled}
                                                aria-label={'移出学员 ' + student.name + ' ' + student.account}
                                                onClick={() => remove(student.student_id)}
                                            >
                                                移出
                                            </Button>
                                        ),
                                    },
                                ]}
                            />
                            {removedIds.length > 0 && (
                                <section aria-label="待移出学员">
                                    <Typography.Text strong>待移出学员</Typography.Text>
                                    <ul>
                                        {base.students
                                            .filter(({ student_id }) => removedIds.includes(student_id))
                                            .map((student) => (
                                                <li key={student.student_id}>
                                                    {student.name} · {student.account}
                                                    <Button
                                                        type="link"
                                                        size="small"
                                                        disabled={!canWrite || editsDisabled || atLimit}
                                                        aria-label={'撤销移出 ' + student.name + ' ' + student.account}
                                                        onClick={() =>
                                                            setRemovedIds((ids) =>
                                                                ids.filter((id) => id !== student.student_id),
                                                            )
                                                        }
                                                    >
                                                        撤销移出
                                                    </Button>
                                                </li>
                                            ))}
                                    </ul>
                                </section>
                            )}
                        </>
                    )}
                </Space>
            )}
        </Modal>
    );
}
