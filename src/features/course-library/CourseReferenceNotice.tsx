/** @fileoverview 展示独立课程在路线当前编排和最近发布快照中的引用。 */

import { Alert, Button, Empty, Modal, Spin } from 'antd';
import { useState } from 'react';
import type { CourseRef, RouteRecord } from '../learning-data/types';

function versionLabel(reference: CourseRef) {
    return reference.sharedVersionNumber
        ? 'v' + reference.sharedVersionNumber
        : reference.sharedVersionId
          ? '已绑定课程版本'
          : '未绑定版本';
}

export default function CourseReferenceNotice({
    courseId,
    routes,
    sourceRouteId,
    error,
    retry,
}: {
    courseId: string;
    routes?: RouteRecord[];
    sourceRouteId?: string;
    error?: string;
    retry: () => void;
}) {
    const [open, setOpen] = useState(false);
    const references = (routes ?? []).flatMap((route) => {
        return (['draft', 'published'] as const).flatMap((kind) => {
            const content = route[kind];
            const reference = content?.stages
                .flatMap((stage) => stage.courses)
                .find((course) => course.course_id === courseId);
            return content && reference ? [{ id: route.route_id, name: content.name, kind, reference }] : [];
        });
    });
    const source = references.find((item) => item.id === sourceRouteId && item.kind === 'draft');

    return (
        <>
            <Alert
                type="warning"
                showIcon
                title="当前内容：独立课程草稿"
                description={
                    <>
                        {source && (
                            <div>
                                {source.name}当前编排引用：{versionLabel(source.reference)}
                            </div>
                        )}
                        保存或发布课程后，须在路线中采用新版本并发布路线，学员才会看到变更。
                    </>
                }
                action={
                    <Button
                        onClick={() => {
                            if (!routes && !error && !sourceRouteId) retry();
                            setOpen(true);
                        }}
                    >
                        查看引用
                    </Button>
                }
            />
            <Modal open={open} title="课程路线引用" footer={null} onCancel={() => setOpen(false)}>
                <p>分别显示已保存的当前编排与各路线的最近发布快照。</p>
                {error ? (
                    <Alert type="error" title={error} action={<Button onClick={retry}>重试路线引用</Button>} />
                ) : !routes ? (
                    <Spin />
                ) : references.length ? (
                    <ul>
                        {references.map(({ id, name, kind, reference }) => (
                            <li key={id + kind}>
                                {name} · {versionLabel(reference)} · {kind === 'draft' ? '当前编排' : '最近发布快照'}
                            </li>
                        ))}
                    </ul>
                ) : (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无路线引用" />
                )}
            </Modal>
        </>
    );
}
