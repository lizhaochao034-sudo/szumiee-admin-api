import { DownloadOutlined } from '@ant-design/icons';
import { Alert, Button, Checkbox, Descriptions, Flex, Input, Modal, Select, Tag, Typography, message } from 'antd';
import { useState } from 'react';
import { canDemoConfirm, demoConfirmCourses } from './demoRepository';
import { courseKey, courseLabels, type CourseProgress, type StudentDetail } from './model';

type ProgressActionsProps = {
    student: StudentDetail;
    onChange: (value: StudentDetail) => void;
};

type Action = 'select' | 'review' | 'export' | null;

function courseTitle(course: CourseProgress) {
    return course.name + ' · v' + course.version;
}

function ineligibleReason(student: StudentDetail, course: CourseProgress) {
    if (student.training === 'withdrawn') return '已退出培训';
    if (course.archived) return '已归档';
    if (course.confirmed) return '已确认通过';
    return courseLabels[course.state];
}

/**
 * 在浏览器中下载当前学员的演示快照。
 *
 * @param student 已在导出预览中核对的学员详情。
 */
function downloadDemoProgress(student: StudentDetail, exportType: string) {
    const payload = { demo: true, scope: 'current-learner', exportType, student };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'learning-progress-demo-' + encodeURIComponent(student.id) + '.json';
    document.body.append(link);
    try {
        link.click();
    } finally {
        link.remove();
        // 等待浏览器接收下载请求后，再释放对象 URL。
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
}

/**
 * 提供当前学员的模拟确认和演示导出入口。切换学员时丢弃未提交的操作。
 *
 * @param props 当前学员详情及接收本地更新的回调。
 */
export default function ProgressActions(props: ProgressActionsProps) {
    return <LearnerActions key={props.student.id} {...props} />;
}

function LearnerActions({ student, onChange }: ProgressActionsProps) {
    const [action, setAction] = useState<Action>(null);
    const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
    const [authorized, setAuthorized] = useState(false);
    const [exportType, setExportType] = useState('table');
    const [note, setNote] = useState('');
    const [messageApi, messageHolder] = message.useMessage();

    const selectedCourses = student.courses.filter((course) => selectedKeys.includes(courseKey(course)));
    const canApply =
        selectedKeys.length > 0 &&
        selectedKeys.length === selectedCourses.length &&
        selectedCourses.every((course) => canDemoConfirm(student, course));
    const learner = student.name + '（' + student.account + '）';

    function close() {
        setAction(null);
        setAuthorized(false);
        setExportType('table');
        setSelectedKeys([]);
        setNote('');
    }

    function submitConfirmation() {
        if (!canApply || !authorized) return;

        try {
            const updatedStudent = demoConfirmCourses(student, selectedKeys, note.trim());
            onChange(updatedStudent);
            close();
            void messageApi.success('已模拟确认 ' + selectedKeys.length + ' 门课程');
        } catch (error) {
            void messageApi.error(error instanceof Error ? error.message : '模拟确认失败，请重试。');
        }
    }

    function submitExport() {
        try {
            downloadDemoProgress(student, exportType);
            close();
            void messageApi.success('已发起演示 JSON 下载');
        } catch {
            void messageApi.error('演示文件下载失败，请重试。');
        }
    }

    return (
        <>
            {messageHolder}
            <Button
                onClick={() => {
                    const current = student.courses.find(
                        (course) => course.name === student.currentCourse && canDemoConfirm(student, course),
                    );
                    setSelectedKeys(current ? [courseKey(current)] : []);
                    setAction('select');
                }}
            >
                老师直接确认
            </Button>
            <Button type="primary" icon={<DownloadOutlined />} onClick={() => setAction('export')}>
                个人导出
            </Button>

            <Modal
                title={action === 'review' ? '核对课程直接确认' : '老师直接确认课程'}
                open={action === 'select' || action === 'review'}
                onCancel={close}
                footer={
                    <Flex gap="small" justify="end">
                        <Button onClick={close}>取消</Button>
                        {action === 'review' && (
                            <Button
                                onClick={() => {
                                    setAuthorized(false);
                                    setAction('select');
                                }}
                            >
                                返回修改
                            </Button>
                        )}
                        <Button
                            type="primary"
                            disabled={!canApply || (action === 'review' && !authorized)}
                            onClick={action === 'review' ? submitConfirmation : () => setAction('review')}
                        >
                            {action === 'review' ? '提交确认' : '核对确认范围'}
                        </Button>
                    </Flex>
                }
            >
                <Flex vertical gap="middle">
                    <Typography.Text strong>所选学员：{learner}</Typography.Text>
                    {action === 'review' ? (
                        <>
                            <Typography.Text>即将确认以下 {selectedCourses.length} 门课程：</Typography.Text>
                            <Flex vertical gap="small">
                                {selectedCourses.map((course) => (
                                    <Typography.Text key={courseKey(course)}>{courseTitle(course)}</Typography.Text>
                                ))}
                            </Flex>
                            <Typography.Text>依据：{note.trim() || '未填写'}</Typography.Text>
                            <Alert type="info" showIcon title="结果保存在当前演示页面。" />
                            <Checkbox checked={authorized} onChange={(event) => setAuthorized(event.target.checked)}>
                                确认仅更新以上课程完成／确认事实，保留章节记录及等级
                            </Checkbox>
                            {!canApply && (
                                <Alert type="warning" showIcon title="确认范围已变化，请返回上一步重新选择。" />
                            )}
                        </>
                    ) : (
                        <>
                            <label>
                                认定依据（选填）
                                <Input.TextArea
                                    value={note}
                                    onChange={(event) => setNote(event.target.value)}
                                    maxLength={1000}
                                    rows={3}
                                />
                            </label>
                            {student.stage === '初阶' && (
                                <Button
                                    size="small"
                                    onClick={() =>
                                        setSelectedKeys(
                                            student.courses
                                                .filter((course) => canDemoConfirm(student, course))
                                                .map(courseKey),
                                        )
                                    }
                                >
                                    选择全部可确认初阶课程
                                </Button>
                            )}
                            {!student.courses.some((course) => canDemoConfirm(student, course)) && (
                                <Alert
                                    type="info"
                                    showIcon
                                    title={
                                        student.training === 'withdrawn'
                                            ? '学员已退出培训，无法确认课程。'
                                            : '当前学员暂无可确认的课程。'
                                    }
                                />
                            )}
                            <Checkbox.Group value={selectedKeys} onChange={setSelectedKeys} aria-label="选择课程">
                                <Flex vertical gap="small">
                                    {student.courses.map((course) => {
                                        const eligible = canDemoConfirm(student, course);
                                        return (
                                            <Flex key={courseKey(course)} gap="small" align="center" wrap>
                                                <Checkbox value={courseKey(course)} disabled={!eligible}>
                                                    {courseTitle(course)}
                                                </Checkbox>
                                                {!eligible && <Tag>{ineligibleReason(student, course)}</Tag>}
                                            </Flex>
                                        );
                                    })}
                                </Flex>
                            </Checkbox.Group>
                            <Typography.Text type="secondary">
                                只确认课程事实，不授予工程师等级，不补造章节和任务记录。
                            </Typography.Text>
                        </>
                    )}
                </Flex>
            </Modal>

            <Modal
                title="个人学习情况导出"
                open={action === 'export'}
                onCancel={close}
                cancelText="取消"
                okText="确认导出"
                onOk={submitExport}
            >
                <Flex vertical gap="middle">
                    <Alert type="info" showIcon title="导出范围仅限当前学员，文件为演示 JSON。" />
                    <Descriptions column={1} size="small">
                        <Descriptions.Item label="当前学员">{learner}</Descriptions.Item>
                        <Descriptions.Item label="导出内容">
                            学员资料、课程与章节任务（{student.courses.length} 门课程，含历史版本）、学习事件（
                            {student.events.length} 条）、徽章（{student.badges.length} 枚）
                        </Descriptions.Item>
                    </Descriptions>
                    <label>
                        导出格式（离线原型）
                        <Select
                            aria-label="导出格式"
                            value={exportType}
                            onChange={setExportType}
                            options={[
                                { value: 'table', label: '表格数据 JSON · 含章节记录' },
                                { value: 'report', label: '汇总报告 JSON · 含章节记录' },
                            ]}
                        />
                    </label>
                    <Typography.Text strong>课程记录范围</Typography.Text>
                    {student.courses.length > 0 ? (
                        <ul>
                            {student.courses.map((course) => (
                                <li key={courseKey(course)}>
                                    {courseTitle(course)} · {course.archived ? '历史版本' : '当前版本'} ·{' '}
                                    {courseLabels[course.state]}
                                    {course.percent !== null && ' · ' + course.percent + '%'}
                                    {course.confirmed && ' · 已确认通过'}
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <Typography.Text type="secondary">暂无课程记录</Typography.Text>
                    )}
                </Flex>
            </Modal>
        </>
    );
}
