import { Alert, Button, Empty, Modal, Spin, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { sharedRoutePublication, type SharedRouteRelease } from '../learning-data/sharedRoutePublication';

const { Title } = Typography;

type ReadState =
    | { status: 'loading' }
    | { status: 'failed'; message: string }
    | { status: 'ready'; snapshot: SharedRouteRelease['snapshot'] };

/** 只展示发布时固化的内容。关闭弹窗或切换路线会卸载组件并取消读取。 */
export default function SharedRouteReleasePreview({ routeId, onClose }: { routeId: string; onClose: () => void }) {
    const [state, setState] = useState<ReadState>({ status: 'loading' });
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        const controller = new AbortController();
        // 等同步清理完成再发请求，避免 StrictMode 的探测挂载重复读取。
        void Promise.resolve()
            .then(async () => {
                if (controller.signal.aborted) return;
                const { snapshot } = await sharedRoutePublication.getRelease(routeId, controller.signal);
                if (!controller.signal.aborted) setState({ status: 'ready', snapshot });
            })
            .catch((error: unknown) => {
                if (!controller.signal.aborted)
                    setState({
                        status: 'failed',
                        message: error instanceof Error ? error.message : '发布快照加载失败，请重试。',
                    });
            });
        return () => controller.abort();
    }, [routeId, attempt]);

    return (
        <Modal open title="已发布预览" onCancel={onClose} footer={<Button onClick={onClose}>关闭</Button>} width={960}>
            {state.status === 'loading' && (
                <div role="status">
                    <Spin /> 正在加载已发布快照…
                </div>
            )}
            {state.status === 'failed' && (
                <Alert
                    type="error"
                    showIcon
                    title={state.message}
                    action={
                        <Button
                            size="small"
                            autoInsertSpace={false}
                            onClick={() => {
                                setState({ status: 'loading' });
                                setAttempt((value) => value + 1);
                            }}
                        >
                            重试
                        </Button>
                    }
                />
            )}
            {state.status === 'ready' && (
                <div className="learning-routes lr-preview">
                    <div>
                        <Title level={4}>{state.snapshot.name || '未命名路线'}</Title>
                        {state.snapshot.description && (
                            <div className="lr-description">{state.snapshot.description}</div>
                        )}
                    </div>
                    {state.snapshot.stages.length === 0 && (
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无阶段" />
                    )}
                    {state.snapshot.stages.map((stage, stageIndex) => (
                        <section key={stageIndex}>
                            <Title level={5}>{stage.name}</Title>
                            {stage.courses.length > 0 ? (
                                <ul>
                                    {stage.courses.map((course, courseIndex) => (
                                        <li key={course.course_id + ':' + courseIndex}>{course.name}</li>
                                    ))}
                                </ul>
                            ) : (
                                <p>暂无课程</p>
                            )}
                        </section>
                    ))}
                </div>
            )}
        </Modal>
    );
}
