/**
 * @fileoverview 本地演示工作区的路线管理：切换路线、编辑草稿、校验并发布，以及维护受众。
 *
 * 数据全部经注入的 LearningRepository 读写（实现为 ../learning-data/sharedCourseRepository.ts），
 * 保存与发布最终落到 repo.saveRoute；发布前用 ../learning-data/validation.ts 的
 * validateRoute 校验名称、阶段与先修关系。写操作互斥执行，失败通过页面提示呈现。
 * 课程编排委托给 RouteArrangement，新建课程与章节维护经回调交给外层导航。
 */

import { DownOutlined, EllipsisOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Dropdown, Empty, Input, Modal, Typography } from 'antd';
import type { ReactNode } from 'react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
    LearningRepository,
    LearningSnapshot,
    RouteAudience,
    RouteAudienceOptions,
    RouteContent,
    RouteRecord,
} from '../learning-data/types';
import { validateRoute } from '../learning-data/validation';
import RouteArrangement, { type RouteArrangementHandle } from './RouteArrangement';
import { AudienceMatchCheck, AudiencePicker } from './RouteAudienceDialogs';
import { useAudiencePreview } from './audience-preview';
import CreateRouteDialog from './RouteDraftDialog';
import { PreviewAudience, ReleaseDialog } from './RoutePublicationDialogs';
import './route-management.css';

/**
 * 路线工作区的输入契约。
 *
 * readOnly 关闭本地写入；onCreateCourse 与 onEditCourse 供外层跳转到课程编辑；
 * pendingCourse 表示从课程库返回后待追加的课程。
 */
type Props = {
    snapshot: LearningSnapshot;
    repo: LearningRepository;
    refresh: () => Promise<void>;
    onDirty: (dirty: boolean) => void;
    headerActions?: ReactNode;
    readOnly?: boolean;
    selectedRouteId?: string;
    onSelectRoute?: (id: string) => void;
    onCreateCourse?: (target: { routeId: string; stageId: string }) => void;
    onEditCourse?: (target: { courseId: string; chapterId: string; routeId: string; version: number }) => void;
    pendingCourse?: { routeId: string; stageId: string; courseId: string; version: number };
    onPendingCourseHandled?: () => void;
};
/**
 * 本地草稿的编辑状态。
 *
 * initial 是本次编辑的基线，用于判断是否有未保存修改；expectedUpdatedAt 保留路线记录的
 * 更新时间，本地仓储的 saveRoute 不做并发校验，保存时不会提交它。
 */
type Editor = { id: string; initial: RouteContent; content: RouteContent; expectedUpdatedAt?: string };
/** 只读预览弹窗的标题与内容。 */
type Preview = { title: string; content: RouteContent };
/** 正在进行的写操作，用于按钮 loading 与全局禁用。 */
type Operation = 'draft' | 'publish' | 'delete' | 'create';

const { Text, Title } = Typography;
/** 路线既无草稿也无已发布内容时使用的编辑基线。 */
const emptyRoute: RouteContent = { name: '', period: '', description: '', stages: [] };

/**
 * 运行本地学习路线工作区。
 *
 * readOnly 时只读展示且不进入草稿编辑；编辑态以基线与当前内容的结构比较判断 dirty，
 * 未应用的课程编排由 RouteArrangement 的 pending 单独上报后再合并成外层的未保存状态。
 *
 * @param props 本地数据快照、仓储、刷新与导航回调。
 */
export default function RouteManagement({
    snapshot,
    repo,
    refresh,
    onDirty,
    headerActions,
    readOnly = false,
    selectedRouteId,
    onSelectRoute,
    onCreateCourse,
    onEditCourse,
    pendingCourse,
    onPendingCourseHandled,
}: Props) {
    const [routeId, setRouteId] = useState<string | null>(null);
    const [createOpen, setCreateOpen] = useState(false);
    const [createError, setCreateError] = useState<string>();
    const [arrangementPending, setArrangementPending] = useState(false);
    const arrangement = useRef<RouteArrangementHandle>(null);
    const [infoOpen, setInfoOpen] = useState(false);
    const [draftEditor, setEditor] = useState<Editor | null>(null);
    // 只读入口只展示快照，所有本地写入（含新建）都要求 local。
    const local = !readOnly;
    const canCreate = local;
    // 只读时即使残留草稿状态也不暴露给界面，保证渲染与写入入口一致。
    const editor = canCreate ? draftEditor : null;
    const [preview, setPreview] = useState<Preview | null>(null);
    const [operation, setOperation] = useState<Operation | null>(null);
    const [check, setCheck] = useState<'draft' | 'publish' | null>(null);
    const [notice, setNotice] = useState<{ type: 'success' | 'error' | 'warning'; text: string } | null>(null);
    const [scopeOpen, setScopeOpen] = useState(false);
    const [matchOpen, setMatchOpen] = useState(false);
    const [release, setRelease] = useState<Editor | null>(null);
    const [newCourseSelection, setNewCourseSelection] = useState<{
        routeId: string;
        stageId: string;
        courseId: string;
        key: string;
    }>();
    const [options, setOptions] = useState<{
        repo: LearningRepository;
        value?: RouteAudienceOptions;
        error?: string;
    }>();
    // 只采用当前仓储返回的选项；切换仓储后，旧请求的结果直接忽略。
    const audienceOptions = options?.repo === repo ? options.value : undefined;
    const optionsError = options?.repo === repo ? options.error : undefined;
    // 草稿按结构比较判断未保存修改；未应用的编排由 arrangementPending 另行上报。
    const dirty = editor !== null && JSON.stringify(editor.initial) !== JSON.stringify(editor.content);
    const busy = operation !== null;
    // 提交锁用 ref 立即生效，避免同一帧内的重复点击绕过异步的 busy 状态。
    const submitLock = useRef(false);
    const dirtyCallback = useRef(onDirty);

    // 用 ref 转发最新的 onDirty，避免回调变化触发多余的 layout effect。
    useLayoutEffect(() => {
        dirtyCallback.current = onDirty;
    }, [onDirty]);
    // 未保存状态包含未应用的编排；只读时始终报告为干净。
    useLayoutEffect(() => {
        dirtyCallback.current(canCreate && (dirty || arrangementPending));
    }, [canCreate, dirty, arrangementPending]);
    // 卸载时复位，避免离开工作区后仍拦截导航。
    useLayoutEffect(() => () => dirtyCallback.current(false), []);

    const requestedRouteId = selectedRouteId ?? routeId;
    // 选中路线被删除后回退到首条路线，避免工作区空白。
    const activeRoute = snapshot.routes.find((route) => route.route_id === requestedRouteId) ?? snapshot.routes[0];
    const canEdit = activeRoute && local;
    // 进入编辑要求本地可写且存在路线；只读入口不显示编辑按钮。
    const content = editor?.content;
    // 编辑中的内容优先于快照，未保存修改才能持续显示。
    const displayed = content ?? activeRoute?.draft ?? activeRoute?.published;
    const displayedId = editor?.id ?? activeRoute?.route_id;
    // 只有导航方指定的正是当前展示路线时才聚焦新课程，避免误切到其他路线。
    const focusCourse = newCourseSelection?.routeId === displayedId ? newCourseSelection : undefined;
    // 校验结果只在尝试发布后计算，编辑过程中不持续报错。
    const errors = content && check === 'publish' ? validateRoute(content, snapshot.courses) : [];
    // 名称缺失与 validateRoute 分开提示：保存草稿只要求名称非空。
    const nameMissing = Boolean(check && content && !content.name.trim());
    const published = editor
        ? snapshot.routes.find((route) => route.route_id === editor.id)?.published
        : activeRoute?.published;
    const draft = content ?? activeRoute?.draft;
    const displayedAudience = useAudiencePreview(repo, displayed?.audience, local && Boolean(displayed));
    // 受众选项只在相关弹窗打开时按需读取，避免工作区首屏请求。
    const needOptions = local && (scopeOpen || matchOpen || Boolean(preview || release));
    const pendingStage =
        displayedId === pendingCourse?.routeId
            ? displayed?.stages.find(({ stage_id }) => stage_id === pendingCourse?.stageId)
            : undefined;
    const pendingRecord = snapshot.courses.find(({ course_id }) => course_id === pendingCourse?.courseId);
    const pendingVersion = pendingRecord?.versions.find(({ version }) => version === pendingCourse?.version);
    // 只有新课程属于当前路线、版本可用且尚未被引用时才允许追加。
    const canAdd = Boolean(
        pendingStage &&
        pendingVersion &&
        pendingRecord?.status !== 'disabled' &&
        !displayed?.stages.some(({ courses }) =>
            courses.some(({ course_id }) => course_id === pendingCourse?.courseId),
        ),
    );

    // 读取失败转为可展示的提示；active 标记丢弃关闭弹窗后返回的结果。
    useEffect(() => {
        if (!needOptions) return;
        let active = true;
        void repo.loadAudienceOptions().then(
            (value) => {
                if (active) setOptions({ repo, value });
            },
            () => {
                if (active) setOptions({ repo, error: '无法载入样例学校和学员，请关闭后重试。' });
            },
        );
        return () => {
            active = false;
        };
    }, [needOptions, repo]);

    /**
     * 切换当前路线。
     *
     * 先让 RouteArrangement 处理未应用的编排，再在确有未保存草稿时要求确认放弃。
     *
     * @param id 要打开的路线标识。
     */
    function selectRoute(id: string) {
        if (submitLock.current || (id === displayedId && (!onSelectRoute || id === selectedRouteId))) return;
        guardArrangement((transform) => {
            if (hasRouteChanges(transform) && !window.confirm('当前路线有未保存的修改。放弃修改并切换路线？')) return;
            if (onSelectRoute) onSelectRoute(id);
            else setRouteId(id);
            setEditor(null);
            setCheck(null);
            setNotice(null);
        });
    }

    type Transform = (value: RouteContent) => RouteContent;

    /**
     * 在编排调整确认后执行后续操作。
     *
     * 没有挂载编排面板时直接以恒等转换继续，让回调签名保持一致。
     *
     * @param next 接收最终编排转换的后续操作。
     */
    function guardArrangement(next: (transform: Transform) => void) {
        if (arrangement.current) arrangement.current.guard(next);
        else next((value) => value);
    }

    /**
     * 判断应用指定编排后是否仍有未保存改动。
     *
     * 先合并待应用的编排再比较，避免把「只差一次应用」误判为已保存。
     *
     * @param transform 待合入草稿的编排转换。
     * @returns 草稿有改动时为真；尚未进入编辑时为 null。
     */
    function hasRouteChanges(transform: Transform) {
        return editor && JSON.stringify(editor.initial) !== JSON.stringify(transform(editor.content));
    }

    /**
     * 在处理待应用编排后打开新建路线表单。
     *
     * 清除上一次的提交错误，已有草稿保留到用户确认创建为止。
     */
    function openCreate() {
        if (submitLock.current) return;
        guardArrangement(() => {
            setCreateError(undefined);
            setCreateOpen(true);
        });
    }

    /**
     * 从已有本地路线开启编辑。
     *
     * 优先使用已有草稿，缺少草稿时基于已发布内容，两者都没有则用空白路线占位。
     *
     * @param record 要编辑的本地路线记录。
     */
    function switchEditor(record?: RouteRecord) {
        if (submitLock.current || !record || !canEdit) return;
        const initial = record.draft ?? record.published ?? emptyRoute;
        setRouteId(record.route_id);
        setEditor({ id: record.route_id, initial, content: initial, expectedUpdatedAt: record.updated_at });
        setCheck(null);
        setNotice(null);
    }

    /**
     * 退出路线草稿编辑。
     *
     * 先处理待应用编排，草稿仍有改动时要求确认放弃。
     */
    function exitEditor() {
        if (submitLock.current) return;
        guardArrangement((transform) => {
            if (hasRouteChanges(transform) && !window.confirm('当前路线有未保存的修改。放弃修改并退出编辑？')) return;
            setEditor(null);
            setCheck(null);
            setNotice(null);
        });
    }

    /**
     * 基于当前编辑内容应用一次不可变更新。
     *
     * 提交锁持有期间忽略编辑事件，避免写入途中的修改被随后返回的基线覆盖。
     *
     * @param transform 从当前草稿计算下一份内容的函数。
     */
    function edit(transform: (content: RouteContent) => RouteContent) {
        if (submitLock.current) return;
        setEditor((current) => current && { ...current, content: transform(current.content) });
    }

    /**
     * 互斥执行本地写入，并区分写入失败与写入后刷新失败。
     *
     * 写入成功后先更新编辑基线再刷新列表：即使刷新失败，也不会让已成功的写入被重复提交。
     * 所有失败都转成 notice 提示，不向调用方抛出。
     *
     * @param mode 当前操作类型，用于显示提交状态。
     * @param commit 持久化操作。
     * @param afterCommit 写入成功后立即更新编辑基线的回调。
     * @param text 写入成功后的反馈。
     * @returns 写入和刷新结果均处理完成后的 Promise。
     */
    async function perform(mode: Operation, commit: () => Promise<void>, afterCommit: () => void, text: string) {
        if (!local || submitLock.current) return;
        submitLock.current = true;
        setOperation(mode);
        setNotice(null);
        try {
            await commit();
            afterCommit();
            // 写入成功后立即更新编辑基线，以免因列表刷新失败而重复提交。
            try {
                await refresh();
                setNotice({ type: 'success', text });
            } catch {
                setNotice({ type: 'warning', text: text + ' 列表刷新失败，请重新进入工作区查看。' });
            }
        } catch (error) {
            setNotice({ type: 'error', text: error instanceof Error ? error.message : '操作未完成，请重试。' });
        } finally {
            submitLock.current = false;
            setOperation(null);
        }
    }

    /**
     * 保存草稿或进入发布确认，先合并尚未应用的课程编排。
     *
     * 两条路径共用同一份合并后的内容：保存草稿只要求名称非空，发布还要求
     * ../learning-data/validation.ts 的 validateRoute 通过。校验不通过时保留 check 状态
     * 让界面列出问题，草稿本身保持不变。
     *
     * @param mode 保存草稿或准备本地发布。
     */
    function save(mode: 'draft' | 'publish') {
        if (!editor || submitLock.current || (mode === 'publish' && !local)) return;
        guardArrangement((transform) => {
            // 应用与保存可能处在同一次 React 更新中，提交时直接使用应用后的内容。
            const source = { ...editor, content: transform(editor.content) };
            setCheck(mode);
            setNotice(null);
            if (
                !source.content.name.trim() ||
                (mode === 'publish' && validateRoute(source.content, snapshot.courses).length)
            )
                return;
            if (mode === 'publish') {
                setRelease(source);
                return;
            }
            commit(source, mode);
        });
    }

    /**
     * 提交本地路线并在写入成功后更新编辑状态。
     *
     * 发布成功后退出编辑并打开只读预览；保存草稿则以服务端接受的内容重置编辑基线。
     *
     * @param source 包含已应用编排的编辑快照。
     * @param mode 保存草稿或发布到本地预览。
     */
    function commit(source: Editor, mode: 'draft' | 'publish') {
        const { id, content } = source;
        void perform(
            mode,
            () => repo.saveRoute(id, content, mode),
            () => {
                setCheck(null);
                setRouteId(id);
                if (mode === 'publish') {
                    setRelease(null);
                    setEditor(null);
                    setPreview({ title: '已发布预览', content });
                } else {
                    setEditor({ id, content, initial: content });
                }
            },
            mode === 'publish' ? '路线已在本地发布。' : '路线草稿已保存。',
        );
    }

    /**
     * 将已确认的适用学员范围写入本地草稿。
     *
     * 与现有范围结构等价时不进入编辑态；原本没有受众、确认结果也为空时同样不写入，
     * 避免产生无意义的草稿改动。无论是否写入都关闭选择弹窗。
     *
     * @param audience 学校、身份组、定向加入与排除规则。
     */
    function applyAudience(audience: RouteAudience) {
        if (
            displayed &&
            displayedId &&
            !submitLock.current &&
            JSON.stringify(displayed.audience) !== JSON.stringify(audience) &&
            (displayed.audience || Object.values(audience).some((ids) => ids.length))
        ) {
            setEditor({ id: displayedId, initial: editor?.initial ?? displayed, content: { ...displayed, audience } });
            setNotice(null);
        }
        setScopeOpen(false);
    }

    /**
     * 把在课程库另行创建的指定版本追加到当前路线阶段。
     *
     * 只加入尚未被这条路线引用的课程，并重置「已翻开」状态以定位到新课程，
     * 完成后回报导航方，由外层清除待处理标记。
     */
    function addPendingCourse() {
        if (!pendingCourse || !pendingStage || !displayed || !canAdd || submitLock.current) return;
        const { routeId: id, stageId, courseId, version } = pendingCourse;
        const stages = displayed.stages.map((stage) =>
            stage.stage_id === stageId
                ? { ...stage, courses: [...stage.courses, { course_id: courseId, version, prerequisite_id: null }] }
                : stage,
        );
        setEditor({ id, initial: editor?.initial ?? displayed, content: { ...displayed, stages } });
        setNewCourseSelection({ routeId: id, stageId, courseId, key: crypto.randomUUID() });
        setNotice({ type: 'success', text: '课程已添加到路线草稿。请保存或发布路线。' });
        onPendingCourseHandled?.();
    }

    /**
     * 经用户确认后删除本地路线及其两份内容。
     *
     * 删除前用草稿或已发布名称拼出确认文案，未命名路线回退为「未命名路线」。
     *
     * @param record 包含删除提示所需名称和标识的路线。
     */
    function remove(record: RouteRecord) {
        const name = record.draft?.name || record.published?.name || '未命名路线';
        if (!window.confirm('确定删除「' + name + '」？草稿和已发布内容都将被删除，此操作无法撤销。')) return;
        void perform(
            'delete',
            () => repo.deleteRoute(record.route_id),
            () => {},
            '路线已删除。',
        );
    }

    return (
        <section className="learning-routes" aria-label="路线管理">
            <header className="lr-header">
                <h1>学习路线</h1>
                <div className="lr-header-actions">{headerActions}</div>
            </header>
            <div className="lr-toolbar">
                <nav className="lr-route-switcher" aria-label="具体学习路线">
                    <div className="lr-route-tabs">
                        {snapshot.routes.map((route) => {
                            const name =
                                (editor?.id === route.route_id
                                    ? editor.content.name
                                    : route.draft?.name || route.published?.name) || '未命名路线';
                            return (
                                <button
                                    key={route.route_id}
                                    type="button"
                                    aria-pressed={displayedId === route.route_id}
                                    title={name}
                                    disabled={busy}
                                    onClick={() => selectRoute(route.route_id)}
                                >
                                    {name}
                                </button>
                            );
                        })}
                        {editor && !snapshot.routes.some((route) => route.route_id === editor.id) && (
                            <span className="lr-new-route-tab">{editor.content.name || '新路线草稿'}</span>
                        )}
                    </div>
                    <Button
                        className="lr-new-route"
                        icon={<PlusOutlined />}
                        disabled={!canCreate || busy}
                        aria-label="新建学习路线"
                        title="新建学习路线"
                        onClick={openCreate}
                    />
                </nav>
                {displayed && (
                    <div className="lr-tools">
                        <Button disabled={!local || busy} onClick={() => setScopeOpen(true)}>
                            适用学员
                            {local && displayedAudience?.value
                                ? ' · ' + displayedAudience.value.matchedStudentIds.length + '人'
                                : ''}
                        </Button>
                        <Dropdown
                            trigger={['click']}
                            menu={{
                                items: [
                                    {
                                        key: 'published',
                                        label: published ? '已发布预览' : '尚未发布',
                                        disabled: !published,
                                    },
                                    { key: 'draft', label: '草稿预览', disabled: !draft },
                                ],
                                onClick: ({ key }) => {
                                    const data = key === 'published' ? published : draft;
                                    if (data)
                                        setPreview({
                                            title: key === 'published' ? '已发布预览' : '草稿预览',
                                            content: data,
                                        });
                                },
                            }}
                        >
                            <Button disabled={busy}>
                                预览 <DownOutlined />
                            </Button>
                        </Dropdown>
                        {editor ? (
                            <>
                                <span className="lr-draft-state" aria-live="polite">
                                    {dirty ? '草稿有未保存修改' : '编辑草稿'}
                                </span>
                                <Button data-admin-remove disabled={busy} onClick={exitEditor}>
                                    退出
                                </Button>
                                <Button
                                    type="default"
                                    loading={operation === 'draft'}
                                    disabled={busy}
                                    onClick={() => save('draft')}
                                >
                                    保存草稿
                                </Button>
                                {local && (
                                    <Button
                                        type="primary"
                                        loading={operation === 'publish'}
                                        disabled={busy}
                                        onClick={() => save('publish')}
                                    >
                                        发布
                                    </Button>
                                )}
                            </>
                        ) : (
                            <Button
                                type="primary"
                                disabled={!canEdit || busy}
                                onClick={() => switchEditor(activeRoute)}
                            >
                                编辑路线
                            </Button>
                        )}
                        {/* 更多菜单按操作键打开信息、匹配检查或删除确认。 */}
                        <Dropdown
                            trigger={['click']}
                            menu={{
                                items: [
                                    { key: 'info', label: '路线信息' },
                                    { key: 'match', label: '匹配检查', disabled: !local },
                                    ...(!editor && activeRoute
                                        ? [
                                              {
                                                  key: 'delete',
                                                  label: '删除整条路线',
                                                  className: 'admin-remove-menu',
                                                  danger: true,
                                                  disabled: readOnly,
                                              },
                                          ]
                                        : []),
                                ],
                                onClick: ({ key }) => {
                                    if (key === 'info') setInfoOpen(true);
                                    if (local && key === 'match') setMatchOpen(true);
                                    if (local && key === 'delete' && activeRoute) remove(activeRoute);
                                },
                            }}
                        >
                            <Button disabled={busy}>
                                更多 <EllipsisOutlined />
                            </Button>
                        </Dropdown>
                    </div>
                )}
            </div>
            {notice && <Alert showIcon type={notice.type} title={notice.text} />}
            {(errors.length > 0 || nameMissing) && (
                <Alert
                    type="error"
                    showIcon
                    title={check === 'publish' ? '请修正以下问题后发布' : '无法保存草稿'}
                    description={
                        <ul className="lr-errors">
                            {(errors.length ? errors : ['请填写路线名称。']).map((error) => (
                                <li key={error}>{error}</li>
                            ))}
                        </ul>
                    }
                />
            )}
            {displayed ? (
                <RouteArrangement
                    ref={arrangement}
                    onPendingChange={setArrangementPending}
                    key={focusCourse?.key ?? displayedId}
                    content={displayed}
                    courses={snapshot.courses}
                    edit={editor ? edit : undefined}
                    readOnly={readOnly}
                    disabled={busy}
                    selection={focusCourse}
                    onCreateCourse={
                        local && displayedId && onCreateCourse
                            ? (stageId) => onCreateCourse({ routeId: displayedId, stageId })
                            : undefined
                    }
                    enableEdit={canEdit && !editor && activeRoute ? () => switchEditor(activeRoute) : undefined}
                    onEditChapter={
                        local && displayedId && onEditCourse
                            ? (target) => onEditCourse({ ...target, routeId: displayedId })
                            : undefined
                    }
                />
            ) : (
                <div className="lr-empty">
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无学习路线">
                        <Button type="primary" disabled={!canCreate || busy} onClick={openCreate}>
                            新建路线
                        </Button>
                    </Empty>
                </div>
            )}
            {local && scopeOpen && (
                <AudiencePicker
                    current={displayed?.audience}
                    repo={repo}
                    options={audienceOptions}
                    optionsError={optionsError}
                    close={() => setScopeOpen(false)}
                    confirm={applyAudience}
                />
            )}
            {local && matchOpen && (
                <AudienceMatchCheck
                    routes={snapshot.routes}
                    repo={repo}
                    options={audienceOptions}
                    optionsError={optionsError}
                    close={() => setMatchOpen(false)}
                    onFeedback={(studentId, text) => {
                        const student = audienceOptions?.students.find(({ id }) => id === studentId);
                        setMatchOpen(false);
                        setNotice({
                            type: 'success',
                            text: '已记录本次人工核对线索 · ' + (student?.name ?? studentId) + '：' + text,
                        });
                    }}
                />
            )}
            {local && release && (
                <ReleaseDialog
                    content={release.content}
                    published={published}
                    repo={repo}
                    options={audienceOptions}
                    optionsError={optionsError}
                    busy={busy}
                    close={() => setRelease(null)}
                    confirm={() => {
                        if (editor?.id === release.id && !validateRoute(release.content, snapshot.courses).length)
                            commit(release, 'publish');
                        else setRelease(null);
                    }}
                />
            )}
            {local && pendingCourse && (
                <Modal
                    open
                    centered
                    title="添加新课程到本路线"
                    cancelText="暂不添加"
                    okText="添加到本路线草稿"
                    onCancel={onPendingCourseHandled}
                    onOk={addPendingCourse}
                    okButtonProps={{ disabled: !canAdd || busy }}
                >
                    {canAdd ? (
                        <>
                            <Title level={4}>
                                {pendingVersion?.content.name} · v{pendingCourse.version}
                            </Title>
                            <p>
                                {displayed?.name || '未命名路线'} · {pendingStage?.level}
                            </p>
                            <p className="lr-dialog-note">课程已独立保存。添加后仍需保存或发布路线。</p>
                        </>
                    ) : (
                        <Alert
                            showIcon
                            type="warning"
                            title="当前路线或课程已变化"
                            description="课程保留在课程库，可返回路线后重新选择。"
                        />
                    )}
                </Modal>
            )}
            {canCreate && createOpen && (
                <CreateRouteDialog
                    routes={snapshot.routes}
                    busy={busy}
                    serverError={createError}
                    close={() => setCreateOpen(false)}
                    create={(next) => {
                        if (dirty && !window.confirm('当前路线有未保存的修改。放弃修改并创建新路线？')) return;
                        const id = crypto.randomUUID();
                        void perform(
                            'create',
                            () => repo.saveRoute(id, next, 'draft'),
                            () => {
                                setCreateOpen(false);
                                setRouteId(id);
                                setEditor({ id, content: next, initial: next });
                                setCheck(null);
                            },
                            '学习路线已创建并保存为草稿。',
                        );
                    }}
                />
            )}
            <Modal
                open={infoOpen}
                title="路线信息"
                onCancel={() => setInfoOpen(false)}
                footer={<Button onClick={() => setInfoOpen(false)}>完成</Button>}
                destroyOnHidden
            >
                {content ? (
                    <div className="lr-fields">
                        <label>
                            路线名称 <span className="lr-required">*</span>
                            <Input
                                required
                                disabled={busy}
                                status={nameMissing ? 'error' : undefined}
                                maxLength={200}
                                value={content.name}
                                placeholder="例如：初阶学习路线"
                                onChange={(event) => edit((value) => ({ ...value, name: event.target.value }))}
                            />
                        </label>
                        <label>
                            适用期次 <span className="lr-required">*</span>
                            <Input
                                required
                                disabled={busy}
                                status={check === 'publish' && !content.period.trim() ? 'error' : undefined}
                                value={content.period}
                                placeholder="例如：2026-01"
                                onChange={(event) => edit((value) => ({ ...value, period: event.target.value }))}
                            />
                        </label>
                        <label className="lr-full-width">
                            路线说明
                            <Input.TextArea
                                disabled={busy}
                                value={content.description}
                                autoSize={{ minRows: 2, maxRows: 5 }}
                                onChange={(event) => edit((value) => ({ ...value, description: event.target.value }))}
                            />
                        </label>
                    </div>
                ) : (
                    displayed && (
                        <div className="lr-info-summary">
                            <Title level={4}>{displayed.name || '未命名路线'}</Title>
                            <Text type="secondary">{displayed.period || '未设置期次'}</Text>
                            {displayed.description && <div className="lr-description">{displayed.description}</div>}
                        </div>
                    )
                )}
            </Modal>
            <Modal
                open={preview !== null}
                title={preview?.title}
                onCancel={() => setPreview(null)}
                footer={<Button onClick={() => setPreview(null)}>关闭</Button>}
                width={960}
                destroyOnHidden
            >
                {preview && (
                    <div className="learning-routes lr-preview">
                        <div>
                            <Title level={4}>{preview.content.name || '未命名路线'}</Title>
                            <Text type="secondary">{preview.content.period || '未设置期次'}</Text>
                            {preview.content.description && (
                                <div className="lr-description">{preview.content.description}</div>
                            )}
                        </div>
                        {local && <PreviewAudience repo={repo} content={preview.content} options={audienceOptions} />}
                        <RouteArrangement
                            key={preview.title}
                            content={preview.content}
                            courses={snapshot.courses}
                            readOnly={readOnly}
                        />
                    </div>
                )}
            </Modal>
        </section>
    );
}
