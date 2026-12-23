/**
 * @fileoverview 共享路线的管理工作区：切换路线、编辑服务端草稿、维护适用名单并发布版本。
 *
 * 详情与写操作全部走 ../learning-data/sharedRoutePublication.ts 的接口（读取名单、保存名单、
 * 发布路线），写入后以服务端返回的规范草稿作为编辑基线。写入入口由外层传入的
 * sharedDraftActions 决定，缺席时整个工作区只读；路线编排复用 RouteArrangement。
 */

import { DownOutlined, EllipsisOutlined, PlusOutlined } from '@ant-design/icons';
import { RouteSwitcher } from './RouteSwitcher';
import { Alert, Button, Dropdown, Empty, Input, Modal, Spin, Typography } from 'antd';
import { sharedCoursePeriod } from '../learning-data/sharedCourseRepository';
import NewStandaloneCourse from '../course-library/NewStandaloneCourse';
import RouteArrangement from './RouteArrangement';
import SharedRouteRecipientsDialog from './SharedRouteRecipientsDialog';
import CreateRouteDialog from './RouteDraftDialog';
import { SharedPublishDialog } from './SharedRoutePublishDialog';
import SharedRouteReleasePreview from './SharedRouteReleasePreview';
import LearningPageHeader from '../../shared/LearningPageHeader';
import RouteWorkflow, { type WorkflowMode } from './RouteWorkflow';
import './route-management.css';
import { type SharedRouteManagementProps } from './routeManagement/model';
import { useSharedRouteManagement } from './hooks/useSharedRouteManagement';

const { Text, Title } = Typography;

/**
 * 管理共享路线的草稿、编排与发布。
 *
 * 路线摘要用于列表导航；首次选中仅有摘要的路线时，调用方须同步置位 detailPending，并在
 * 详情加载成功后把完整内容合入 snapshot，否则编辑、草稿预览与发布入口都保持禁用。创建与保存
 * 都以服务端返回的规范草稿作为新的编辑基线，发布则依赖打开确认框时记下的草稿更新时间与名单版本。
 *
 * @param props 路线列表与课程摘要、写入接口、导航回调及详情加载状态。
 */
export default function SharedRouteManagement(props: SharedRouteManagementProps) {
    const {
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
    } = useSharedRouteManagement(props);
    return (
        <>
            {creatingHere && newCourse && targetStage && (
                <section className="lr-route-create">
                    <LearningPageHeader title="新建独立课程" actions={newCourseActions?.(cancelCourse)} />
                    <NewStandaloneCourse
                        key={newCourse.stageId}
                        origin={{
                            routeId: newCourse.routeId,
                            stageId: newCourse.stageId,
                            level: targetStage.level,
                            publish: adoptNewCourse,
                        }}
                        onDirty={setCourseDirty}
                        onSaving={setCourseSaving}
                        onCancel={cancelCourse}
                        onSaved={(_, notice) => closeCourse(notice)}
                    />
                </section>
            )}
            <section
                className="learning-routes learning-routes--fixed"
                aria-label="路线管理"
                style={creatingHere ? { display: 'none' } : undefined}
            >
                <LearningPageHeader
                    title="学习路线"
                    actions={headerActions}
                    className="lr-header"
                    actionsClassName="lr-header-actions"
                />
                <div className="lr-toolbar">
                    <nav className="lr-route-switcher" aria-label="具体学习路线">
                        <RouteSwitcher
                            items={snapshot.routes.map((route) => ({
                                value: route.route_id,
                                label:
                                    (editor?.id === route.route_id
                                        ? editor.content.name
                                        : route.draft?.name || route.published?.name) || '未命名路线',
                            }))}
                            active={displayedId}
                            draft={editor?.content.name || '新路线草稿'}
                            disabled={busy}
                            onSelect={selectRoute}
                        />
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
                            {displayedId && (
                                <Button disabled={busy} onClick={() => setRosterRouteId(displayedId)}>
                                    适用成员
                                    {recipientState?.value ? ' · ' + recipientState.value.students.length + '人' : ''}
                                </Button>
                            )}
                            {recipientState?.value && (
                                <span className="lr-draft-state" aria-live="polite">
                                    {savedChanges ? '已发布 · 草稿待发布' : live ? '已发布' : '未发布'}
                                </span>
                            )}
                            {/* 按菜单键选择草稿或已发布版本，打开对应内容的只读预览。 */}
                            <Dropdown
                                trigger={['click']}
                                menu={{
                                    items: [
                                        { key: 'published', label: '已发布预览', disabled: !displayedId },
                                        { key: 'draft', label: '草稿预览', disabled: !draft || !activeDetailReady },
                                    ],
                                    onClick: ({ key }) => {
                                        if (key === 'published' && displayedId)
                                            setReleasePreview({ routeId: displayedId, selectionId });
                                        if (key === 'draft' && draft && activeDetailReady)
                                            setPreview({ title: '草稿预览', content: draft });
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
                                        type="primary"
                                        loading={operation === 'draft'}
                                        disabled={busy || !activeDetailReady || staleEditor}
                                        onClick={saveDraft}
                                    >
                                        保存草稿
                                    </Button>
                                </>
                            ) : (
                                <Button
                                    data-learning-primary=""
                                    type="primary"
                                    disabled={!canEdit || busy}
                                    onClick={() => switchEditor(activeRoute)}
                                >
                                    编辑路线
                                </Button>
                            )}
                            {canPublish && (
                                <Button
                                    data-learning-primary=""
                                    autoInsertSpace={false}
                                    type={editor ? 'default' : 'primary'}
                                    loading={operation === 'publish'}
                                    disabled={busy || Boolean(publishBlock)}
                                    title={publishBlock}
                                    onClick={() => {
                                        if (
                                            displayedId &&
                                            publishStamp &&
                                            recipientState?.value &&
                                            !publishBlock &&
                                            !submitLock.current
                                        ) {
                                            setSharedRelease({
                                                id: displayedId,
                                                stamp: publishStamp,
                                                revision: recipientState.value.revision,
                                                count: recipientState.value.students.length,
                                            });
                                        }
                                    }}
                                >
                                    {live ? '重新发布' : '发布'}
                                </Button>
                            )}
                            <Dropdown
                                placement="bottomRight"
                                classNames={{ root: 'lr-more-popup' }}
                                trigger={['click']}
                                menu={{
                                    items: [
                                        { key: 'info', label: '路线信息' },
                                        { key: 'preview', label: '匹配检查' },
                                        {
                                            key: 'archive',
                                            label: '删除路线',
                                            className: 'admin-remove-menu',
                                            danger: true,
                                            disabled:
                                                !canCreate ||
                                                !publishStamp ||
                                                !!editor ||
                                                arrangementPending ||
                                                !['draft', 'active', 'published'].includes(
                                                    activeRoute?.databaseStatus ?? '',
                                                ),
                                        },
                                    ],
                                    onClick: ({ key }) => {
                                        if (key === 'info') {
                                            if (displayed && displayedId)
                                                setInfo({
                                                    id: displayedId,
                                                    name: displayed.name,
                                                    description: displayed.description ?? '',
                                                    stamp: publishStamp,
                                                });
                                        } else if (displayedId)
                                            setWorkflow({ mode: key as WorkflowMode, id: displayedId });
                                    },
                                }}
                            >
                                <Button disabled={busy || !activeDetailReady}>
                                    更多 <EllipsisOutlined />
                                </Button>
                            </Dropdown>
                        </div>
                    )}
                </div>
                {workflow && workflow.id === displayedId && (canCreate || workflow.mode === 'preview') && (
                    <RouteWorkflow
                        key={displayedId + workflow.mode}
                        mode={workflow.mode}
                        id={displayedId}
                        name={displayed?.name ?? displayedId}
                        stamp={publishStamp}
                        canFeedback={canCreate}
                        routes={snapshot.routes}
                        close={() => setWorkflow(undefined)}
                    />
                )}
                {notice && <Alert showIcon type={notice.type} title={notice.text} />}
                {staleEditor && (
                    <Alert
                        showIcon
                        type="warning"
                        title="服务端草稿已更新。请核对后退出并重新编辑。"
                        action={
                            latestDraft?.draft && (
                                <Button
                                    size="small"
                                    onClick={() => {
                                        if (latestDraft.draft)
                                            setPreview({ title: '服务端最新草稿', content: latestDraft.draft });
                                    }}
                                >
                                    查看服务端草稿
                                </Button>
                            )
                        }
                    />
                )}
                {recipientState?.error && (
                    <Alert
                        showIcon
                        type="warning"
                        title={recipientState.error}
                        action={
                            <Button
                                size="small"
                                onClick={() => {
                                    setRecipientResult(undefined);
                                    setRecipientReload((value) => value + 1);
                                }}
                            >
                                重新读取
                            </Button>
                        }
                    />
                )}
                {nameMissing && <Alert type="error" showIcon title="无法保存草稿" description="请填写路线名称。" />}
                {detailError ? (
                    <Alert
                        showIcon
                        type="error"
                        title={detailError}
                        action={
                            retryDetail && (
                                <Button size="small" onClick={retryDetail}>
                                    重试
                                </Button>
                            )
                        }
                    />
                ) : detailPending ? (
                    <div className="lr-empty" role="status">
                        <Spin /> 正在加载路线详情…
                    </div>
                ) : displayed ? (
                    <RouteArrangement
                        ref={arrangement}
                        onPendingChange={setArrangementPending}
                        key={displayedId}
                        content={displayed}
                        courses={[
                            ...snapshot.courses.filter(
                                (course) => !createdCourses.some((created) => created.course_id === course.course_id),
                            ),
                            ...createdCourses,
                        ]}
                        requestedSelection={courseSelection}
                        edit={editor ? edit : undefined}
                        readOnly={!canEdit && !editor}
                        shared
                        disabled={busy}
                        loadCourse={loadCourse}
                        onCreateCourse={
                            canEdit && displayedId && canCreateCourse && displayed.period === sharedCoursePeriod
                                ? (stageId, resume) => {
                                      if (pending?.courseId) {
                                          const previous = pending.courseId;
                                          const added = displayed.stages.some((stage) =>
                                              stage.courses.some((item) => item.course_id === previous),
                                          );
                                          if (added) creation.finish();
                                      }
                                      if (!editor) switchEditor(activeRoute);
                                      setNewCourse({ routeId: displayedId, stageId, resume });
                                  }
                                : undefined
                        }
                        enableEdit={canEdit && !editor && activeRoute ? () => switchEditor(activeRoute) : undefined}
                        onOpenSharedCourse={
                            displayedId && onOpenSharedCourse
                                ? (courseId, versionId) =>
                                      onOpenSharedCourse({ courseId, routeId: displayedId, versionId })
                                : undefined
                        }
                        onEditSharedChapter={
                            displayedId && onEditSharedChapter
                                ? (target) => onEditSharedChapter({ ...target, routeId: displayedId })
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
                {rosterRouteId && rosterRouteId === displayedId && (
                    <SharedRouteRecipientsDialog
                        key={`recipients-${rosterRouteId}`}
                        canWrite={canCreate}
                        routeId={rosterRouteId}
                        routeName={displayed?.name ?? ''}
                        onClose={() => setRosterRouteId(undefined)}
                        onRead={(value, message) => {
                            setRecipientResult({ id: rosterRouteId, value });
                            if (message) setNotice({ type: 'success', text: message });
                        }}
                    />
                )}
                {canPublish && sharedRelease && sharedRelease.id === displayedId && (
                    <SharedPublishDialog
                        live={live}
                        busy={busy}
                        blocked={Boolean(publishBlock)}
                        name={displayed?.name}
                        count={sharedRelease.count}
                        close={() => setSharedRelease(undefined)}
                        confirm={() => void confirmSharedPublish()}
                    />
                )}
                {sharedDraftActions && createOpen && (
                    <CreateRouteDialog
                        routes={snapshot.routes}
                        busy={busy}
                        fixedPeriod={sharedCoursePeriod}
                        loadSource={loadRoute}
                        serverError={createError}
                        close={() => setCreateOpen(false)}
                        create={(next) => {
                            if (dirty && !window.confirm('当前路线有未保存的修改。放弃修改并创建新路线？')) return;
                            void writeShared('create', () => sharedDraftActions.create(next));
                        }}
                    />
                )}
                <Modal
                    open={!!info && info.id === displayedId}
                    title="路线信息"
                    onCancel={() => setInfo(undefined)}
                    destroyOnHidden
                    footer={
                        <>
                            <Button onClick={() => setInfo(undefined)}>{canEdit ? '取消' : '关闭'}</Button>
                            {canEdit && (
                                <Button
                                    data-learning-primary=""
                                    className="lr-info-apply"
                                    type="primary"
                                    disabled={busy || !info?.name.trim() || staleEditor || info?.stamp !== publishStamp}
                                    onClick={() => {
                                        if (!info || info.id !== displayedId || !canEdit || submitLock.current) return;
                                        if (!editor) switchEditor(activeRoute);
                                        edit((value) => ({ ...value, name: info.name, description: info.description }));
                                        setInfo(undefined);
                                    }}
                                >
                                    应用到草稿
                                </Button>
                            )}
                        </>
                    }
                >
                    {info && (
                        <div className="lr-info-form">
                            <label>
                                路线名称
                                <Input
                                    required
                                    maxLength={200}
                                    readOnly={!canEdit}
                                    disabled={busy}
                                    value={info.name}
                                    onChange={(e) => setInfo({ ...info, name: e.target.value })}
                                />
                            </label>
                            {canEdit && !info.name.trim() && <Alert type="error" title="请填写路线名称。" />}
                            <label>
                                路线说明
                                <Input.TextArea
                                    rows={4}
                                    maxLength={2000}
                                    readOnly={!canEdit}
                                    disabled={busy}
                                    value={info.description}
                                    onChange={(e) => setInfo({ ...info, description: e.target.value })}
                                />
                            </label>
                            {canEdit && (staleEditor || info.stamp !== publishStamp) && (
                                <Alert type="warning" title="路线版本已更新，请重新读取后再编辑。" />
                            )}
                        </div>
                    )}
                </Modal>
                {showRelease && releasePreview && (
                    <SharedRouteReleasePreview
                        key={releasePreview.routeId}
                        routeId={releasePreview.routeId}
                        onClose={() => setReleasePreview(undefined)}
                    />
                )}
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
                            <RouteArrangement
                                key={preview.title}
                                content={preview.content}
                                courses={snapshot.courses}
                                shared
                                readOnly
                                loadCourse={loadCourse}
                            />
                        </div>
                    )}
                </Modal>
            </section>
        </>
    );
}
