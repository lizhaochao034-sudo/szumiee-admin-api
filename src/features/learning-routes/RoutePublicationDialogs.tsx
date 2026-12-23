/**
 * @fileoverview 本地演示的发布确认弹窗与受众预览片段，用于在发布前核对覆盖范围。
 *
 * 预计人数统一由 audience-preview.ts 的 useAudiencePreview 计算；发布确认比较草稿与既有
 * 发布内容的受众，得出新增与移出名单。两者都只读，真正的写入见 RouteManagement 的
 * commit 与 LearningRepository.saveRoute。
 */

import { Alert, Modal, Spin, Typography } from 'antd';
import type { LearningRepository, RouteAudienceOptions, RouteContent } from '../learning-data/types';
import { studentNames, useAudiencePreview } from './audience-preview';

const { Title } = Typography;

/**
 * 在只读预览中显示该路线内容预计覆盖的学员。
 *
 * 人数由 useAudiencePreview 依据 content.audience 计算，计算中与计算失败分别显示提示文字；
 * studentNames 把学员标识换成姓名，缺少样例选项时回退为标识本身。
 *
 * @param props 本地仓储、路线内容与用于补充姓名的样例选项。
 */
export function PreviewAudience({
    repo,
    content,
    options,
}: {
    repo: LearningRepository;
    content: RouteContent;
    options?: RouteAudienceOptions;
}) {
    const result = useAudiencePreview(repo, content.audience);
    return (
        <div className="lr-audience-impact" role="status">
            {result?.value ? (
                <>
                    适用学员 · {result.value.matchedStudentIds.length} 人：
                    {studentNames(result.value.matchedStudentIds, options)}
                </>
            ) : (
                (result?.error ?? '正在计算适用学员…')
            )}
        </div>
    );
}

/**
 * 发布前核对本地路线内容与受众变化。
 *
 * 同时预览发布后的受众与既有发布内容的受众，据此算出新增与移出名单；首次发布没有基线，
 * 移出名单固定为空。任一预览或选项读取失败时禁用确认按钮，避免在数据缺失时发布。
 *
 * @param props 待发布草稿、既有发布内容、本地仓储、样例选项与表单回调。
 */
export function ReleaseDialog({
    content,
    published,
    repo,
    options,
    optionsError,
    busy,
    close,
    confirm,
}: {
    content: RouteContent;
    published?: RouteContent | null;
    repo: LearningRepository;
    options?: RouteAudienceOptions;
    optionsError?: string;
    busy: boolean;
    close: () => void;
    confirm: () => void;
}) {
    // 发布前后各算一次受众，两次结果都就绪才能给出增减对比。
    const next = useAudiencePreview(repo, content.audience);
    const previous = useAudiencePreview(repo, published?.audience, Boolean(published));
    // 选项读取失败或任一预览失败都阻止发布。
    const error = optionsError ?? next?.error ?? previous?.error;
    const nextIds = next?.value?.matchedStudentIds;
    // 首次发布没有基线，移出名单固定为空。
    const previousIds = published ? previous?.value?.matchedStudentIds : [];
    const added = nextIds?.filter((id) => !previousIds?.includes(id)) ?? [];
    const removed = previousIds?.filter((id) => !nextIds?.includes(id)) ?? [];
    // 课程数按各阶段累加，与弹窗中展示的路线内容一致。
    const courses = content.stages.reduce((total, stage) => total + stage.courses.length, 0);
    return (
        <Modal
            open
            centered
            title="发布学习路线"
            cancelText="继续编辑"
            okText="确认发布"
            onCancel={busy ? undefined : close}
            onOk={confirm}
            keyboard={!busy}
            mask={{ closable: !busy }}
            closable={!busy}
            cancelButtonProps={{ disabled: busy }}
            confirmLoading={busy}
            okButtonProps={{ disabled: Boolean(error || !options || !nextIds || !previousIds) }}
        >
            <div className="lr-dialog-fields">
                <Title level={4}>{content.name}</Title>
                <p className="lr-dialog-note">
                    发布将更新本机的学员端预览，包括各阶段的课程引用与适用范围。真实学习记录保持原样。
                </p>
                {error ? (
                    <Alert type="error" showIcon title={error} />
                ) : nextIds && previousIds && options ? (
                    <div className="lr-audience-impact">
                        <strong>
                            共 {courses} 门课程，{nextIds.length} 位适用学员（排除优先）
                        </strong>
                        <div>预计适用：{studentNames(nextIds, options)}</div>
                        {added.length > 0 && (
                            <div>
                                新增 {added.length} 人：{studentNames(added, options)}
                            </div>
                        )}
                        {removed.length > 0 && (
                            <div>
                                移出 {removed.length} 人：{studentNames(removed, options)}
                            </div>
                        )}
                        {next?.value && next.value.excludedStudentIds.length > 0 && (
                            <div>排除优先：{studentNames(next.value.excludedStudentIds, options)}</div>
                        )}
                    </div>
                ) : (
                    <Spin />
                )}
            </div>
        </Modal>
    );
}
