// 协调共享路线读取、编辑、保存和发布操作。
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CourseRecord, RouteContent, RouteRecord } from '../../learning-data/types';
import { sharedRoutePublication, type SharedRouteRecipients } from '../../learning-data/sharedRoutePublication';
import { RouteVersionConflict, courseCreation } from '../../learning-data/sharedCourseRepository';
import { useAdminSession } from '../../auth/session';
import { mapCourse } from '../../learning-data/sharedLearningSnapshot';
import type { SharedCourseDetail } from '../../learning-data/sharedCourseRepository';
import type { Version } from '../../learning-data/sharedCourseVersions';
import { type RouteArrangementHandle } from '../RouteArrangement';
import { type WorkflowMode } from '../RouteWorkflow';
import { type SharedRouteManagementProps, type Editor, type Preview, type Operation } from '../routeManagement/model';

// 协调共享路线读取、编辑、保存和发布操作。
export function useSharedRouteManagement({
    snapshot,
    onDirty,
    onCourseSaving,
    newCourseActions,
    headerActions,
    sharedDraftActions,
    selectedRouteId,
    onSelectRoute,
    canCreateCourse,
    onOpenSharedCourse,
    onEditSharedChapter,
    detailPending,
    detailError,
    retryDetail,
    loadRoute,
    loadCourse,
}: SharedRouteManagementProps) {
    const [routeId, setRouteId] = useState<string | null>(null);
    const [createOpen, setCreateOpen] = useState(false);
    const [createError, setCreateError] = useState<string>();
    const [newEntry, setNewCourse] = useState<{
        routeId: string;
        stageId: string;
        courseId?: string;
        resume?: (id?: string) => void;
    }>();
    const [courseDirty, setCourseDirty] = useState(false);
    const [courseSaving, setCourseSaving] = useState(false);
    const resumePicker = newEntry?.resume;
    useLayoutEffect(() => {
        onCourseSaving?.(courseSaving);
    }, [courseSaving, onCourseSaving]);
    const [createdCourses, setCreatedCourses] = useState<CourseRecord[]>([]);
    const [courseSelection, setCourseSelection] = useState<{ stageId: string; courseId: string }>();
    const [arrangementPending, setArrangementPending] = useState(false);
    const arrangement = useRef<RouteArrangementHandle>(null);
    const [workflow, setWorkflow] = useState<{ mode: WorkflowMode; id: string }>();
    const [info, setInfo] = useState<{ id: string; name: string; description: string; stamp?: string }>();
    const [draftEditor, setEditor] = useState<Editor | null>(null);
    // 没有写入接口即只读，后面的编辑态判断都以它为前提。
    const canCreate = Boolean(sharedDraftActions);
    // 写入接口被收回时立即丢弃残留的编辑态，保证渲染与写入入口一致。
    const editor = canCreate ? draftEditor : null;
    const [preview, setPreview] = useState<Preview | null>(null);
    const [releasePreview, setReleasePreview] = useState<{ routeId: string; selectionId: string | undefined }>();
    const [operation, setOperation] = useState<Operation | null>(null);
    const [check, setCheck] = useState<'draft' | null>(null);
    const [notice, setNotice] = useState<{ type: 'success' | 'error' | 'warning'; text: string } | null>(null);
    const [rosterRouteId, setRosterRouteId] = useState<string>();
    const [sharedRelease, setSharedRelease] = useState<{
        id: string;
        stamp: string;
        revision: string;
        count: number;
    }>();
    const [recipientResult, setRecipientResult] = useState<{
        id: string;
        value?: SharedRouteRecipients;
        error?: string;
    }>();
    const [recipientReload, setRecipientReload] = useState(0);
    // 草稿按结构比较判断未保存修改；未应用的编排由 arrangementPending 另行上报。
    const dirty = editor !== null && JSON.stringify(editor.initial) !== JSON.stringify(editor.content);
    const busy = operation !== null;
    // 提交锁用 ref 立即生效，避免同一帧内的重复点击绕过异步的 busy 状态。
    const submitLock = useRef(false);
    // 用 ref 转发最新的 onDirty，回调变化不会触发额外的 layout effect。
    const dirtyCallback = useRef(onDirty);

    useLayoutEffect(() => {
        dirtyCallback.current = onDirty;
    }, [onDirty]);
    // 未保存状态包含未应用的课程编排；无写入接口时始终报告为干净。
    useLayoutEffect(() => {
        dirtyCallback.current(canCreate && (dirty || arrangementPending || courseDirty || courseSaving));
    }, [canCreate, dirty, arrangementPending, courseDirty, courseSaving]);
    // 卸载时复位，避免离开工作区后仍拦截导航。
    useLayoutEffect(() => () => dirtyCallback.current(false), []);

    // 外部指定优先于内部选择，二者都没有时回退到首条路线。
    const requestedRouteId = selectedRouteId ?? routeId;
    // 选中的路线被删除后回退到首条，避免工作区空白。
    const activeRoute = snapshot.routes.find((route) => route.route_id === requestedRouteId) ?? snapshot.routes[0];
    // 详情加载中或加载失败时，编辑、草稿预览与发布都应被阻断。
    const activeDetailReady = !detailPending && !detailError;
    // 只有带服务端草稿与更新时间的路线才可编辑，其余只读。
    const canEdit =
        activeDetailReady &&
        activeRoute &&
        Boolean(
            sharedDraftActions && activeRoute.databaseStatus === 'draft' && activeRoute.updated_at && activeRoute.draft,
        );
    const content = editor?.content;
    // 编辑内容优先于快照，未保存的修改才能持续显示。
    const displayed = content ?? activeRoute?.draft ?? activeRoute?.published;
    const displayedId = editor?.id ?? activeRoute?.route_id;
    const creation = courseCreation(useAdminSession().identity.id, displayedId ?? '');
    const pending = creation.pending();
    // 刷新只恢复原路线中已保存的阶段，已有引用则不再添加。
    const recovered =
        !editor &&
        canEdit &&
        pending?.courseId &&
        pending.stageId &&
        displayedId &&
        displayed?.stages.some((stage) => stage.stage_id === pending.stageId) &&
        !displayed.stages.some((stage) => stage.courses.some((item) => item.course_id === pending.courseId))
            ? { routeId: displayedId, stageId: pending.stageId, courseId: pending.courseId }
            : undefined;
    const newCourse = newEntry ?? recovered;
    const targetStage = displayed?.stages.find((item) => item.stage_id === newCourse?.stageId);
    const creatingHere = canCreate && canCreateCourse && newCourse?.routeId === displayedId && newCourse && targetStage;
    function closeCourse(notice?: string) {
        creation.finish();
        resumePicker?.();

        setNewCourse(undefined);
        setCourseDirty(false);
        if (notice) setNotice({ type: 'success', text: notice });
    }
    function cancelCourse() {
        if (courseSaving || (courseDirty && !window.confirm('课程有未保存的修改，确定放弃并返回？'))) return;
        closeCourse();
    }
    // 写入期间暂停名单主体切换，避免把旧路线的名单带给新的选择。
    const sharedId = !busy ? displayedId : undefined;
    // 只采用当前展示路线的名单结果，切换后迟到的响应直接忽略。
    const recipientState = recipientResult?.id === displayedId ? recipientResult : undefined;
    const live = Boolean(recipientState?.value?.published_at);
    // 发布校验优先用编辑态记下的更新时间，未进入编辑时退回快照的更新时间。
    const publishStamp = editor?.expectedUpdatedAt ?? activeRoute?.updated_at;
    const latestDraft = activeRoute?.route_id === editor?.id ? activeRoute : undefined;
    const staleEditor = Boolean(
        editor && activeDetailReady && latestDraft?.updated_at && latestDraft.updated_at !== editor.expectedUpdatedAt,
    );
    // 名单读取完成时会带回它对应的已发布草稿时间，用来判断草稿是否领先于发布。
    const publishedStamp = recipientState?.value?.published_updated_at;
    // 两个时间不同说明草稿在发布之后又保存过，需要重新发布才生效。
    const savedChanges = Boolean(live && publishedStamp && publishStamp && publishedStamp !== publishStamp);
    // 阻断原因按「详情 → 草稿 → 名单」的顺序给出，界面上只显示第一条。
    const publishBlock = !activeDetailReady
        ? '请等待路线详情加载完成。'
        : staleEditor
          ? '请先核对服务端最新草稿。'
          : dirty || arrangementPending
            ? '请先保存路线草稿。'
            : !recipientState?.value
              ? '请先读取适用成员名单。'
              : undefined;
    // 必须存在可发布的草稿更新时间，且路线仍是草稿状态或正在编辑。
    const canPublish =
        canCreate &&
        ((activeRoute?.route_id === displayedId && activeRoute?.databaseStatus === 'draft') || Boolean(editor)) &&
        Boolean(publishStamp);
    // 名称是保存草稿的唯一必填项，和本地版一样在提交后才提示。
    const nameMissing = Boolean(check && content && !content.name.trim());
    const draft = content ?? activeRoute?.draft;
    // URL 返回/前进也会切换路线，立即隐藏旧弹窗并清除它的打开状态。
    const selectionId = activeRoute?.route_id;
    const showRelease =
        releasePreview && releasePreview.routeId === displayedId && releasePreview.selectionId === selectionId;
    if (releasePreview && !showRelease) setReleasePreview(undefined);
    useEffect(() => {
        // 名单随当前展示路线与重读计数刷新，同一路线已有结果时不重复请求。
        if (!sharedId || rosterRouteId === sharedId) return;
        const controller = new AbortController();
        // 请求携带 AbortSignal，依赖变化或卸载即取消。
        void sharedRoutePublication
            .getRecipients(sharedId, controller.signal)
            .then((value) => {
                if (!controller.signal.aborted) setRecipientResult({ id: sharedId, value });
            })
            .catch((error: unknown) => {
                if (!controller.signal.aborted)
                    setRecipientResult({
                        id: sharedId,
                        error: error instanceof Error ? error.message : '无法读取适用成员名单。',
                    });
            });
        return () => controller.abort();
    }, [sharedId, rosterRouteId, recipientReload]);

    /**
     * 切换当前路线。
     *
     * 先让 RouteArrangement 处理未应用的编排，草稿仍有改动时要求确认放弃；确认后清空编辑态、
     * 名单与发布状态。有 onSelectRoute 时由外部切换，否则只改内部选中标识。
     *
     * @param id 要打开的路线标识。
     */
    function selectRoute(id: string) {
        // 正在写入，或点击的正是当前展示路线时直接返回，避免重复确认。
        if (submitLock.current || (id === displayedId && (!onSelectRoute || id === selectedRouteId))) return;
        guardArrangement((transform) => {
            if (hasRouteChanges(transform) && !window.confirm('当前路线有未保存的修改。放弃修改并切换路线？')) return;
            if (onSelectRoute) onSelectRoute(id);
            else setRouteId(id);
            setEditor(null);
            setReleasePreview(undefined);
            setRosterRouteId(undefined);
            setSharedRelease(undefined);
            setCheck(null);
            setNotice(null);
        });
    }

    // 编排转换：接收当前路线内容，返回应用课程调整后的内容。
    type Transform = (value: RouteContent) => RouteContent;

    /**
     * 在编排调整确认后执行后续操作。
     *
     * 没有挂载编排面板时以恒等转换继续，让回调签名保持一致。
     *
     * @param next 接收最终编排转换的后续操作。
     */
    function guardArrangement(next: (transform: Transform) => void) {
        // 有未应用的编排时先弹确认，用户取消则不会继续执行 next。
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
     * 清除上一次的提交错误；已有草稿保留到用户确认创建为止。
     */
    function openCreate() {
        if (submitLock.current) return;
        guardArrangement(() => {
            setCreateError(undefined);
            setCreateOpen(true);
        });
    }

    /**
     * 以服务端草稿开启编辑。
     *
     * 记录 updated_at 作为保存时的并发校验依据；缺少草稿或更新时间的路线直接忽略，
     * 保证进入编辑后总能提交有效的 expected_updated_at。
     *
     * @param record 已加载完整内容且允许编辑的路线。
     */
    function switchEditor(record?: RouteRecord) {
        if (submitLock.current || !record || !canEdit) return;
        if (!record.draft || !record.updated_at) return;
        const initial = record.draft;
        setRouteId(record.route_id);
        setEditor({ id: record.route_id, initial, content: initial, expectedUpdatedAt: record.updated_at });
        setCheck(null);
        setNotice(null);
    }

    /**
     * 退出共享路线草稿编辑。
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
     * 按打开确认框时记下的草稿更新时间与名单版本发布路线。
     *
     * 成功时用服务端回应的名单与发布时间更新状态；失败时清除该路线的名单缓存，
     * 促使界面重新读取后再试。两种结果都会关闭确认框并释放提交锁。
     *
     * @returns 发布请求与界面状态收尾完成后的 Promise。
     */
    async function confirmSharedPublish() {
        // 确认框的目标必须仍是当前展示路线，且没有出现新的阻断原因。
        if (!canPublish || !sharedRelease || sharedRelease.id !== displayedId || publishBlock || submitLock.current) {
            return;
        }

        const { id, stamp, revision } = sharedRelease;
        submitLock.current = true;
        setOperation('publish');
        setNotice(null);
        try {
            const value = await sharedRoutePublication.publish(id, stamp, revision);
            // 缺少发布时间的响应视为异常，不覆盖已有的名单状态。
            if (!value.published_at) throw new Error('未读取到发布状态。');
            setRecipientResult({ id, value });
            setNotice({ type: 'success', text: '学习路线已发布。' });
        } catch (error) {
            // 只清除本次目标的名单缓存，其他路线已读取的结果保持不变。
            setRecipientResult((result) => (result?.id === id ? undefined : result));
            if (error instanceof RouteVersionConflict) retryDetail?.();
            setNotice({
                type: 'error',
                text: error instanceof Error ? error.message : '发布失败，请核对当前草稿后重试。',
            });
        } finally {
            setSharedRelease(undefined);
            setOperation(null);
            submitLock.current = false;
        }
    }

    /**
     * 保存共享路线草稿及已应用的课程编排。
     *
     * 提交编辑基线的 updated_at 以及编辑开始时已持久化的阶段标识，供服务端区分新增与删除；
     * 名称为空时只标记校验状态，不发起请求。
     */
    function adoptNewCourse(course: SharedCourseDetail, version: Version) {
        if (
            !newCourse ||
            newCourse.routeId !== displayedId ||
            (newCourse.courseId && course.course_id !== newCourse.courseId)
        )
            return;
        if (editor?.content.stages.some((stage) => stage.courses.some((item) => item.course_id === course.course_id))) {
            setNewCourse(undefined);
            return;
        }
        setCreatedCourses((items) => [
            ...items.filter((item) => item.course_id !== course.course_id),
            mapCourse(course),
        ]);
        if (resumePicker) {
            creation.finish();
            resumePicker(course.course_id);

            setNewCourse(undefined);
            setCourseDirty(false);
            return;
        }
        if (!editor) switchEditor(activeRoute);
        const { stageId } = newCourse;
        edit((value) => ({
            ...value,
            stages: value.stages.map((stage) =>
                stage.stage_id !== stageId
                    ? stage
                    : {
                          ...stage,
                          courses: [
                              ...stage.courses,
                              {
                                  course_id: course.course_id,
                                  prerequisite_id: null,
                                  version: 0,
                                  sharedVersionId: version.version_id,
                                  sharedVersionNumber: version.version_number,
                                  sharedVersionName: version.name,
                              },
                          ],
                      },
            ),
        }));
        setCourseSelection({ stageId, courseId: course.course_id });
        setNewCourse(undefined);
        setNotice({ type: 'success', text: '课程已发布并加入路线草稿。请保存路线草稿。' });
    }

    function saveDraft() {
        if (!editor || !sharedDraftActions || !activeDetailReady || staleEditor || submitLock.current) return;
        guardArrangement((transform) => {
            // 应用和保存可能处于同一轮 React 更新，直接使用转换后的路线内容。
            const content = transform(editor.content);
            setCheck('draft');
            setNotice(null);
            if (!content.name.trim()) return;
            // 只有编辑开始时已存在的阶段算已持久化，新阶段交给服务端创建。
            const persistedStageIds = new Set(editor.initial.stages.map(({ stage_id }) => stage_id));
            void writeShared('draft', () =>
                sharedDraftActions.save(editor.id, content, editor.expectedUpdatedAt, persistedStageIds),
            );
        });
    }

    /**
     * 执行创建或保存，并以服务端返回的规范草稿更新编辑基线。
     *
     * 写入期间互斥；失败时保留草稿与表单输入，创建失败写进弹窗，保存失败写进页面提示。
     *
     * @param mode 写入类型，决定反馈位置以及创建成功后是否切换路线。
     * @param write 返回服务端规范记录的写入操作。
     * @returns 写入与状态收尾完成后的 Promise。
     */
    async function writeShared(mode: 'create' | 'draft', write: () => Promise<RouteRecord>) {
        if (submitLock.current) return;
        submitLock.current = true;
        setOperation(mode);
        setCreateError(undefined);
        setNotice(null);
        try {
            const record = await write();
            // 响应缺少可编辑草稿时按失败处理，避免把过期内容当成新基线。
            if (!record.draft || !record.updated_at || record.databaseStatus !== 'draft') {
                throw new Error('未返回可编辑的路线草稿，请重新打开工作区确认保存结果。');
            }
            setRouteId(record.route_id);
            if (mode === 'draft' && pending?.courseId) creation.finish();
            // 创建成功时通知外层选中新路线，保持标签页与当前路线一致。
            if (mode === 'create') onSelectRoute?.(record.route_id);
            setEditor({
                id: record.route_id,
                initial: record.draft,
                content: record.draft,
                expectedUpdatedAt: record.updated_at,
            });
            setCheck(null);
            setCreateOpen(false);
            setNotice({
                type: 'success',
                text: mode === 'create' ? '学习路线已创建并保存为草稿。' : '路线草稿已保存。',
            });
        } catch (error) {
            const text = error instanceof Error ? error.message : '操作未完成，请重试。';
            if (mode === 'create') setCreateError(text);
            else {
                if (error instanceof RouteVersionConflict) {
                    setRecipientResult(undefined);
                    retryDetail?.();
                }
                setNotice({ type: 'error', text });
            }
        } finally {
            setOperation(null);
            submitLock.current = false;
        }
    }

    return {
        snapshot,
        newCourseActions,
        headerActions,
        sharedDraftActions,
        canCreateCourse,
        onOpenSharedCourse,
        onEditSharedChapter,
        detailPending,
        detailError,
        retryDetail,
        loadRoute,
        loadCourse,
        createOpen,
        setCreateOpen,
        createError,
        setNewCourse,
        setCourseDirty,
        setCourseSaving,
        createdCourses,
        courseSelection,
        arrangementPending,
        setArrangementPending,
        arrangement,
        workflow,
        setWorkflow,
        info,
        setInfo,
        canCreate,
        editor,
        preview,
        setPreview,
        releasePreview,
        setReleasePreview,
        operation,
        notice,
        setNotice,
        rosterRouteId,
        setRosterRouteId,
        sharedRelease,
        setSharedRelease,
        setRecipientResult,
        setRecipientReload,
        dirty,
        busy,
        submitLock,
        activeRoute,
        activeDetailReady,
        canEdit,
        displayed,
        displayedId,
        creation,
        pending,
        newCourse,
        targetStage,
        creatingHere,
        closeCourse,
        cancelCourse,
        recipientState,
        live,
        publishStamp,
        latestDraft,
        staleEditor,
        savedChanges,
        publishBlock,
        canPublish,
        nameMissing,
        draft,
        selectionId,
        showRelease,
        selectRoute,
        openCreate,
        switchEditor,
        exitEditor,
        edit,
        confirmSharedPublish,
        adoptNewCourse,
        saveDraft,
        writeShared,
    };
}
