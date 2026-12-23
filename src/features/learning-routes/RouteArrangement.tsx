/**
 * @fileoverview 编排学习路线的阶段、课程顺序与先修关系，并展示选中课程的章节详情。
 *
 * 本组件只读写外层草稿，不直接调用仓储：所有改动经 edit 回调交给 RouteManagement
 * 或 SharedRouteManagement，落盘与发布也由外层负责。因此同一条编排会走三条路径：
 * 编辑字段先暂存到 pendingFields（尚未生效）；「应用」经 course-arrangement.ts 的
 * planArrangement 校验后合并进草稿；保存与发布再由外层补做名称校验和
 * ../learning-data/validation.ts 的 validateRoute 校验。切换选中项或保存前由 guard
 * 拦截未应用的调整。共享模式的课程引用 version 为 0，章节内容需经 loadCourse 按需读取。
 */

import RouteCourseVersionPicker from './RouteCourseVersionPicker';
import { STAGE_LEVELS } from '../learning-data/types';
import { DownOutlined, EllipsisOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Empty, Input, Modal, Select, Space, Spin } from 'antd';
import { arrangementCount } from './course-arrangement';
import './route-arrangement.css';
import { Text } from './arrangement/RouteText';
import { keepArrangement, type ArrangementProps, stageName } from './arrangement/arrangementModel';
import { useRouteArrangement } from './hooks/useRouteArrangement';
import { SharedPicker } from './dialogs/SharedPicker';
import { AddCourseDialog } from './dialogs/AddCourseDialog';
import { UpgradeVersion } from './dialogs/UpgradeVersion';
import { CourseDetail } from './arrangement/CourseDetail';

/**
 * 展示路线阶段、课程和章节，并提供草稿编排。
 * 共享模式可只传选课所需的目录摘要，章节只在选课后读取；本地模式展示固定版本。
 *
 * @param props 路线内容、课程目录、编辑与按需加载接口。
 * @returns 由阶段、课程和课程详情组成的编排界面。
 */
export default function RouteArrangement(props: ArrangementProps) {
    const {
        content,
        courses,
        disabled,
        readOnly,
        shared,
        onCreateCourse,
        enableEdit,
        onEditChapter,
        onOpenSharedCourse,
        onEditSharedChapter,
        setStageId,
        setCourseId,
        sharedChoice,
        setSharedChoice,
        versionsOpen,
        setVersionsOpen,
        setAddingTo,
        showFieldError,
        guardAction,
        setGuardAction,
        setDeleteId,
        edit,
        stages,
        stage,
        addTarget,
        selected,
        selectedIndex,
        catalog,
        displayName,
        selectedVersion,
        databaseCourse,
        detailId,
        versionId,
        detailKey,
        setAttempt,
        detail,
        selectedContent,
        selectedPrerequisite,
        invalidPrerequisite,
        used,
        availableCourses,
        fields,
        pending,
        maxOrder,
        candidates,
        issue,
        invalidSelection,
        deleteTarget,
        deleteDependents,
        courseName,
        issueText,
        guard,
        clearPending,
        changeFields,
        applyArrangement,
        changeStageLevel,
        updateReference,
        addStage,
        removeStage,
        confirmDelete,
    } = useRouteArrangement(props);
    return (
        <div className="lr-board">
            <section className="lr-panel">
                <h2 className="lr-colhead">阶段</h2>
                <div className="lr-scroll" role="region" aria-label="学习阶段" tabIndex={0}>
                    {stages.length ? (
                        <div className="lr-choices" role="group" aria-label="选择阶段">
                            {stages.map((item) => (
                                <Button
                                    key={item.stage_id}
                                    aria-pressed={stage === item}
                                    type="text"
                                    onClick={() => {
                                        if (stage !== item)
                                            guard(() => {
                                                setStageId(item.stage_id);
                                                setCourseId(null);
                                            });
                                    }}
                                >
                                    <span>{stageName(item)}</span>
                                    <span className="lr-choice-suffix">{item.courses.length} 门</span>
                                </Button>
                            ))}
                        </div>
                    ) : (
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无阶段" />
                    )}
                    {edit && stage && (
                        <div className="lr-stage-edit">
                            <label>
                                阶段等级
                                <Select
                                    aria-label="阶段等级"
                                    value={stage.level}
                                    disabled={disabled}
                                    options={STAGE_LEVELS.map((level) => ({ value: level, label: level }))}
                                    onChange={changeStageLevel}
                                />
                            </label>
                            <Text type="secondary">选择已有等级会互换两个阶段的等级。</Text>
                            <Space wrap size={4}>
                                <Button
                                    data-admin-remove
                                    size="small"
                                    danger
                                    type="text"
                                    disabled={disabled}
                                    onClick={() => guard(removeStage)}
                                >
                                    移除阶段
                                </Button>
                            </Space>
                        </div>
                    )}
                    {edit && (
                        <Button
                            className="lr-add-action"
                            type="link"
                            size="small"
                            icon={<PlusOutlined />}
                            disabled={disabled || stages.length >= STAGE_LEVELS.length}
                            onClick={() => guard(addStage)}
                        >
                            新建阶段
                        </Button>
                    )}
                </div>
            </section>
            <section className="lr-panel">
                <h2 className="lr-colhead">课程 · {stage?.courses.length ?? 0}</h2>
                <div className="lr-scroll" role="region" aria-label="阶段课程列表" tabIndex={0}>
                    {stage?.courses.length ? (
                        <div className="lr-choices" role="group" aria-label="选择课程">
                            {stage.courses.map((item, index) => (
                                <div
                                    className={
                                        selected === item ? 'lr-course-row lr-course-row-current' : 'lr-course-row'
                                    }
                                    key={item.course_id + ':' + index}
                                >
                                    {onOpenSharedCourse && !edit ? (
                                        <Button
                                            className="lr-course-row-link"
                                            type="text"
                                            role="link"
                                            onClick={() =>
                                                guard(() => onOpenSharedCourse(item.course_id, item.sharedVersionId))
                                            }
                                        >
                                            <span>{displayName(item)}</span>
                                            {(item.sharedVersionNumber || item.version) > 0 && (
                                                <span className="lr-choice-suffix">
                                                    v{item.sharedVersionNumber ?? item.version}
                                                </span>
                                            )}
                                        </Button>
                                    ) : (
                                        <Button
                                            className={edit ? 'lr-course-row-select-edit' : undefined}
                                            aria-pressed={selected === item}
                                            type="text"
                                            onClick={() => {
                                                if (selected !== item)
                                                    guard((transform) => {
                                                        const nextStage = transform(content).stages.find((candidate) =>
                                                            candidate.courses.some(
                                                                (course) => course.course_id === item.course_id,
                                                            ),
                                                        );
                                                        if (nextStage) setStageId(nextStage.stage_id);
                                                        setCourseId(item.course_id);
                                                    });
                                            }}
                                        >
                                            <span>{displayName(item)}</span>
                                            {(item.sharedVersionNumber || item.version) > 0 && (
                                                <span className="lr-choice-suffix">
                                                    v{item.sharedVersionNumber ?? item.version}
                                                </span>
                                            )}
                                        </Button>
                                    )}
                                    {edit && (
                                        <Button
                                            data-admin-remove
                                            className={
                                                onOpenSharedCourse ? 'lr-course-row-inline-menu' : 'lr-course-row-menu'
                                            }
                                            size="small"
                                            icon={<EllipsisOutlined />}
                                            aria-label={'删除课程：' + displayName(item)}
                                            title="删除课程"
                                            aria-haspopup="dialog"
                                            disabled={disabled}
                                            onClick={() => setDeleteId(item.course_id)}
                                        />
                                    )}
                                </div>
                            ))}
                        </div>
                    ) : (
                        <Empty
                            image={Empty.PRESENTED_IMAGE_SIMPLE}
                            description={stage ? '当前阶段暂无课程' : '请选择阶段'}
                        />
                    )}
                    {stage && (readOnly || onCreateCourse || edit || enableEdit) && (
                        <div className="lr-course-additions">
                            {(readOnly || onCreateCourse) && (
                                <Button
                                    type="dashed"
                                    icon={<PlusOutlined />}
                                    disabled={readOnly || disabled}
                                    onClick={() => guard(() => onCreateCourse?.(stage.stage_id))}
                                >
                                    新建课程
                                </Button>
                            )}
                            {(readOnly || edit || enableEdit) && (
                                <Button
                                    type="link"
                                    disabled={readOnly || disabled}
                                    onClick={() =>
                                        guard(() => {
                                            enableEdit?.();
                                            setAddingTo(stage.stage_id);
                                        })
                                    }
                                >
                                    从课程库添加已有课程
                                </Button>
                            )}
                        </div>
                    )}
                </div>
            </section>
            <section className="lr-panel lr-detail">
                <div className="lr-detail-head">
                    <div>
                        <h2>
                            {selected && onOpenSharedCourse ? (
                                <Button
                                    type="link"
                                    role="link"
                                    className="lr-course-detail-link"
                                    onClick={() =>
                                        guard(() => onOpenSharedCourse(selected.course_id, selected.sharedVersionId))
                                    }
                                >
                                    {displayName(selected)}
                                </Button>
                            ) : selected ? (
                                displayName(selected)
                            ) : (
                                '课程章节'
                            )}
                        </h2>
                        {selected && (!databaseCourse || selectedContent || selected.prerequisite_id) && (
                            <p>
                                {(!databaseCourse || selectedContent) && (
                                    <>
                                        {selectedContent?.chapters.length ?? 0}章 ·{' '}
                                        {selectedContent?.chapters.reduce(
                                            (sum, chapter) => sum + chapter.tasks.length,
                                            0,
                                        ) ?? 0}
                                        项任务
                                    </>
                                )}
                                {!shared && (!databaseCourse || selected.prerequisite_id) && (
                                    <>
                                        {(!databaseCourse || selectedContent) && ' · '}前置：
                                        {selectedPrerequisite
                                            ? displayName(selectedPrerequisite)
                                            : selected.prerequisite_id
                                              ? '课程不存在'
                                              : '无'}
                                        {!databaseCourse && invalidPrerequisite && '（无效）'}
                                    </>
                                )}
                            </p>
                        )}
                    </div>
                    {selected && shared && (selected.sharedVersionNumber || edit) && (
                        <Button
                            disabled={disabled}
                            onClick={() => {
                                setSharedChoice(undefined);
                                setVersionsOpen(true);
                            }}
                        >
                            {selected.sharedVersionNumber ? 'v' + selected.sharedVersionNumber : '选择版本'}{' '}
                            <DownOutlined />
                        </Button>
                    )}
                    {selected && !databaseCourse && (
                        <Button
                            disabled={disabled}
                            onClick={() => setVersionsOpen(true)}
                            aria-label={'课程引用版本 v' + selected.version}
                        >
                            v{selected.version} <DownOutlined />
                        </Button>
                    )}
                </div>
                <div className="lr-scroll" role="region" aria-label="课程章节与详情" tabIndex={0}>
                    {selected && stage ? (
                        <div className="lr-course-detail">
                            {detailId && !detail && (
                                <div role="status">
                                    <Spin size="small" /> 正在加载课程详情…
                                </div>
                            )}
                            {detail?.error && (
                                <Alert
                                    type="error"
                                    showIcon
                                    title={detail.error}
                                    action={
                                        <Button size="small" onClick={() => setAttempt((value) => value + 1)}>
                                            重试
                                        </Button>
                                    }
                                />
                            )}
                            {!detailId && !selectedContent && (
                                <Alert
                                    type="error"
                                    showIcon
                                    title={databaseCourse ? '课程内容不可用' : '引用的课程版本不可用'}
                                />
                            )}
                            {edit && fields && (
                                <fieldset className="lr-course-arrangement">
                                    <legend>本路线安排</legend>
                                    <div className="lr-arrangement-controls">
                                        <div className="lr-select-field">
                                            <Text>阶段</Text>
                                            <Select
                                                aria-label="所在阶段"
                                                disabled={disabled}
                                                status={showFieldError && issue === 'stage' ? 'error' : undefined}
                                                value={fields.stageId}
                                                options={stages.map((item) => ({
                                                    value: item.stage_id,
                                                    label: stageName(item),
                                                }))}
                                                onChange={(id) => {
                                                    const target = stages.find((item) => item.stage_id === id);
                                                    if (target)
                                                        changeFields({
                                                            ...fields,
                                                            stageId: id,
                                                            order: String(
                                                                id === stage.stage_id
                                                                    ? selectedIndex + 1
                                                                    : arrangementCount(target, selected.course_id),
                                                            ),
                                                        });
                                                }}
                                            />
                                        </div>
                                        <label className="lr-select-field">
                                            顺序
                                            <Input
                                                aria-label="课程顺序"
                                                className="lr-arrangement-order"
                                                type="number"
                                                inputMode="numeric"
                                                min={1}
                                                max={maxOrder}
                                                step={1}
                                                value={fields.order}
                                                disabled={disabled}
                                                status={showFieldError && issue === 'order' ? 'error' : undefined}
                                                onChange={(event) =>
                                                    changeFields({ ...fields, order: event.target.value })
                                                }
                                            />
                                        </label>
                                        {!shared && (
                                            <div className="lr-select-field">
                                                <Text>前置</Text>
                                                <Select
                                                    aria-label="前置课程"
                                                    disabled={disabled}
                                                    status={invalidSelection ? 'error' : undefined}
                                                    value={fields.prerequisiteId ?? ''}
                                                    options={[
                                                        { value: '', label: '无前置' },
                                                        ...candidates.map((item) => ({
                                                            value: item.course_id,
                                                            label: displayName(item),
                                                        })),
                                                        ...(invalidSelection && fields.prerequisiteId
                                                            ? [
                                                                  {
                                                                      value: fields.prerequisiteId,
                                                                      label:
                                                                          courseName(fields.prerequisiteId) +
                                                                          '（位置无效）',
                                                                      disabled: true,
                                                                  },
                                                              ]
                                                            : []),
                                                    ]}
                                                    onChange={(id) =>
                                                        changeFields({ ...fields, prerequisiteId: id || null })
                                                    }
                                                />
                                            </div>
                                        )}
                                        <Button
                                            className="lr-arrangement-apply"
                                            disabled={disabled || !pending}
                                            onClick={() => applyArrangement()}
                                        >
                                            应用
                                        </Button>
                                    </div>
                                    {showFieldError && issueText && (
                                        <div role="alert">
                                            <Text type="danger">{issueText}</Text>
                                        </div>
                                    )}
                                    {!showFieldError && invalidSelection && (
                                        <Text type="warning">请调整顺序或更换前置课程。</Text>
                                    )}
                                </fieldset>
                            )}
                            {selectedContent && (
                                <CourseDetail
                                    key={detailKey ?? selected.course_id + ':' + selected.version}
                                    courseId={selected.course_id}
                                    shared={Boolean(databaseCourse)}
                                    content={selectedContent}
                                    version={selected.sharedVersionNumber ?? selectedVersion?.version}
                                    disabled={disabled}
                                    editSharedChapter={
                                        databaseCourse && onEditSharedChapter
                                            ? (chapterId) =>
                                                  guard(() =>
                                                      onEditSharedChapter({ courseId: selected.course_id, chapterId }),
                                                  )
                                            : undefined
                                    }
                                    openEditor={
                                        !readOnly &&
                                        !databaseCourse &&
                                        onEditChapter &&
                                        catalog.get(selected.course_id)?.status !== 'disabled'
                                            ? (chapterId) =>
                                                  guard(() =>
                                                      onEditChapter({
                                                          courseId: selected.course_id,
                                                          chapterId,
                                                          version: selected.version,
                                                      }),
                                                  )
                                            : undefined
                                    }
                                />
                            )}
                        </div>
                    ) : (
                        <p className="lr-panel-empty">{stage ? '当前阶段暂无课程。' : '请选择阶段。'}</p>
                    )}
                </div>
            </section>
            {deleteTarget && (
                <Modal
                    open
                    title="删除课程"
                    cancelText="取消"
                    okText="删除课程"
                    okButtonProps={{ className: 'admin-remove-solid', danger: true, disabled }}
                    onCancel={() => setDeleteId(null)}
                    onOk={() => confirmDelete(deleteTarget.course_id)}
                >
                    <p>确定从当前路线草稿中删除「{displayName(deleteTarget)}」？课程库和已发布路线不受影响。</p>
                    {deleteDependents.length > 0 && (
                        <>
                            <p>确认后，以下课程指向该课程的前置关系将被清空：</p>
                            <ul>
                                {deleteDependents.map((item) => (
                                    <li key={item.course_id}>{displayName(item)}</li>
                                ))}
                            </ul>
                        </>
                    )}
                </Modal>
            )}
            {guardAction && (
                <Modal
                    open
                    title="课程安排尚未应用"
                    onCancel={() => setGuardAction(null)}
                    footer={
                        <Space wrap>
                            <Button onClick={() => setGuardAction(null)}>继续编辑</Button>
                            <Button
                                onClick={() => {
                                    setGuardAction(null);
                                    clearPending();
                                    guardAction(keepArrangement);
                                }}
                            >
                                放弃调整
                            </Button>
                            <Button type="primary" disabled={disabled} onClick={() => applyArrangement(guardAction)}>
                                应用并继续
                            </Button>
                        </Space>
                    }
                >
                    <p>当前课程的阶段、顺序或前置设置尚未应用。请选择如何处理。</p>
                    {showFieldError && issueText && (
                        <div role="alert">
                            <Text type="danger">{issueText}</Text>
                        </div>
                    )}
                </Modal>
            )}
            {selected && shared && versionsOpen && (
                <Modal
                    open
                    title="课程引用版本"
                    onCancel={() => setVersionsOpen(false)}
                    footer={
                        edit ? (
                            <Button
                                type="primary"
                                disabled={!sharedChoice || sharedChoice.version_id === versionId}
                                onClick={() => {
                                    if (!sharedChoice) return;
                                    updateReference((ref) => ({
                                        ...ref,
                                        sharedVersionId: sharedChoice.version_id,
                                        sharedVersionNumber: sharedChoice.version_number,
                                        sharedVersionName: sharedChoice.name,
                                    }));
                                    setVersionsOpen(false);
                                }}
                            >
                                采用此版本
                            </Button>
                        ) : null
                    }
                >
                    <div className="lr-dialog-fields">
                        <Text>
                            {selected.sharedVersionNumber
                                ? '当前采用 v' + selected.sharedVersionNumber
                                : '历史引用未固定版本'}
                        </Text>
                        {edit && (
                            <RouteCourseVersionPicker
                                key={selected.course_id}
                                courseId={selected.course_id}
                                value={sharedChoice}
                                onChange={setSharedChoice}
                            />
                        )}
                    </div>
                </Modal>
            )}
            {selected && !databaseCourse && versionsOpen && (
                <Modal
                    open
                    title="课程版本"
                    onCancel={() => setVersionsOpen(false)}
                    footer={<Button onClick={() => setVersionsOpen(false)}>关闭</Button>}
                >
                    <div className="lr-dialog-fields">
                        <Text>
                            本路线引用 v{selected.version}
                            {selectedVersion ? ' · ' + selectedVersion.content.name : '（不可用）'}
                        </Text>
                        <Text type="secondary">
                            已保存版本：
                            {catalog
                                .get(selected.course_id)
                                ?.versions.map((version) => 'v' + version.version)
                                .join('、') || '无'}
                        </Text>
                        {catalog.get(selected.course_id)?.status === 'disabled' && (
                            <Text type="secondary">课程已停用，现有固定版本仍可查看。</Text>
                        )}
                        {edit && catalog.get(selected.course_id)?.status !== 'disabled' && (
                            <UpgradeVersion
                                key={selected.course_id + ':' + selected.version}
                                disabled={disabled}
                                current={selected.version}
                                versions={catalog.get(selected.course_id)?.versions ?? []}
                                adopt={(version) => {
                                    updateReference((ref) => ({ ...ref, version }));
                                    setVersionsOpen(false);
                                }}
                            />
                        )}
                    </div>
                </Modal>
            )}
            {edit && addTarget && shared && (
                <SharedPicker
                    key={addTarget.stage_id}
                    target={content.name + ' · ' + stageName(addTarget)}
                    courses={courses}
                    used={used}
                    create={onCreateCourse ? (resume) => onCreateCourse(addTarget.stage_id, resume) : undefined}
                    cancel={() => setAddingTo(null)}
                    add={(refs) => {
                        edit((value) => ({
                            ...value,
                            stages: value.stages.map((item) =>
                                item.stage_id === addTarget.stage_id
                                    ? { ...item, courses: [...item.courses, ...refs] }
                                    : item,
                            ),
                        }));
                        setStageId(addTarget.stage_id);
                        setCourseId(refs[0]!.course_id);
                        setAddingTo(null);
                    }}
                />
            )}
            {edit && addTarget && !shared && (
                <AddCourseDialog
                    key={addTarget.stage_id}
                    stage={stageName(addTarget)}
                    courses={availableCourses}
                    shared={shared}
                    onCancel={() => setAddingTo(null)}
                    add={(ref) => {
                        edit((value) => ({
                            ...value,
                            stages: value.stages.map((item) =>
                                item.stage_id === addTarget.stage_id
                                    ? { ...item, courses: [...item.courses, ref] }
                                    : item,
                            ),
                        }));
                        setStageId(addTarget.stage_id);
                        setCourseId(ref.course_id);
                        setAddingTo(null);
                    }}
                />
            )}
        </div>
    );
}
export type { RouteArrangementHandle } from './arrangement/arrangementModel';
