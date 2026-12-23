// 教师确认只提交当前学员及选定报名版本，个人表格只使用此详情的数据。
import { DownloadOutlined } from '@ant-design/icons';
import { Alert, Button, Modal, Select, Table } from 'antd';
import { useState } from 'react';
import { useAdminSession } from '../auth/session';
import CourseConfirmation from './CourseConfirmation';
import { courseKey, courseLabels, type StudentDetail } from './model';
import { readSharedStudentProgress } from './progressApi';

function downloadProgress(student: StudentDetail) {
    const rows: (string | number | null)[][] = [
        [
            '姓名',
            '账号',
            '路线',
            '课程',
            '版本',
            '助教',
            '课程状态',
            '课程进度',
            '章节',
            '章节进度',
            '任务',
            '完成状态',
        ],
    ];
    for (const course of student.courses) {
        const base = [
            student.name,
            student.account,
            student.route ?? '',
            course.name,
            course.version,
            course.tutor ?? '',
            courseLabels[course.state],
            course.percent,
        ];
        if (!course.chapters.length) rows.push(base);
        for (const chapter of course.chapters) {
            const section = [...base, chapter.name, chapter.percent];
            if (!chapter.tasks.length) rows.push(section);
            for (const task of chapter.tasks) {
                rows.push([...section, task.name, task.done === null ? '暂无记录' : task.done ? '已完成' : '未完成']);
            }
        }
    }
    if (rows.length === 1) rows.push([student.name, student.account, student.route ?? '']);
    // 对用户输入开头的表格公式符号转义，避免打开 CSV 时被当作公式。
    const csv = rows
        .map((row) =>
            Array.from({ length: rows[0].length }, (_, index) => {
                const text = String(row[index] ?? '');
                const cell =
                    typeof row[index] === 'string' && /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text;
                return '"' + cell.replaceAll('"', '""') + '"';
            }).join(','),
        )
        .join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = '学员学习记录.csv';
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function StudentProgressActions({
    student,
    onChange,
}: {
    student: StudentDetail;
    onChange: (value: StudentDetail) => void;
}) {
    const { identity } = useAdminSession();
    const canConfirm = identity['write_capabilities']?.['course_confirmation_write'] === true;
    const [exportStudent, setExportStudent] = useState<StudentDetail>();
    const [selecting, setSelecting] = useState(false);
    const [selected, setSelected] = useState<string>();
    const [confirmedCourse, setConfirmedCourse] = useState<string>();
    const [error, setError] = useState('');
    const candidates = student.courses.filter((course) => course.versionId && course.state !== 'completed');
    const course = student.courses.find((item) => item.versionId === confirmedCourse);

    async function refresh() {
        setError('');
        try {
            const result = await readSharedStudentProgress(student.id, new AbortController().signal);
            if (result) onChange(result);
            else setError('无法读取该学员的最新记录。');
        } catch {
            setError('暂时无法读取最新学习记录。');
        }
    }

    return (
        <>
            <Button
                aria-disabled={!canConfirm || undefined}
                onClick={() => {
                    if (!canConfirm) return setError('当前会话未开放教师确认');
                    setSelected(undefined);
                    setSelecting(true);
                }}
            >
                老师直接确认
            </Button>
            <Button type="primary" icon={<DownloadOutlined />} onClick={() => setExportStudent(student)}>
                个人导出
            </Button>
            <Modal
                open={Boolean(exportStudent)}
                title="个人学习情况导出"
                width={640}
                okText="确认导出"
                cancelText="取消"
                cancelButtonProps={{ autoInsertSpace: false }}
                okButtonProps={{ className: 'admin-primary-gradient', disabled: exportStudent !== student }}
                onCancel={() => setExportStudent(undefined)}
                onOk={() => {
                    if (exportStudent !== student) return;
                    downloadProgress(exportStudent);
                    setExportStudent(undefined);
                }}
            >
                {exportStudent && (
                    <>
                        <Alert
                            type="info"
                            title={exportStudent.name + ' · ' + exportStudent.account}
                            description="CSV 包含当前详情中的课程与已有章节、任务记录，包括历史留档。"
                        />
                        {exportStudent !== student && <Alert type="warning" title="学习记录已更新，请重新打开导出。" />}
                        <Table
                            size="small"
                            pagination={false}
                            scroll={{ y: 300 }}
                            dataSource={exportStudent.courses}
                            rowKey={courseKey}
                            locale={{ emptyText: '暂无课程记录' }}
                            columns={[
                                {
                                    title: '课程',
                                    render: (_, item) =>
                                        item.name + (item.version === null ? '' : ' · v' + item.version),
                                },
                                {
                                    title: '学习进度',
                                    render: (_, item) =>
                                        courseLabels[item.state] +
                                        (item.percent === null ? ' · —' : ' · ' + item.percent + '%'),
                                },
                                { title: '记录范围', render: (_, item) => (item.archived ? '历史留档' : '当前记录') },
                            ]}
                        />
                    </>
                )}
            </Modal>
            <Modal
                open={canConfirm && selecting}
                title="老师直接确认"
                okText="核对报名与依据"
                cancelText="取消"
                onCancel={() => setSelecting(false)}
                okButtonProps={{ disabled: !selected }}
                cancelButtonProps={{ autoInsertSpace: false }}
                onOk={() => {
                    setConfirmedCourse(selected);
                    setSelecting(false);
                }}
            >
                <p>
                    当前学员：{student.name} · {student.account}
                </p>
                {candidates.length ? (
                    <Select
                        aria-label="选择报名课程"
                        value={selected}
                        onChange={setSelected}
                        style={{ width: '100%' }}
                        options={candidates.map((item) => ({
                            value: item.versionId,
                            label: item.name + ' · v' + item.version,
                        }))}
                    />
                ) : (
                    <Alert type="info" title="暂无可确认的报名版本。" />
                )}
            </Modal>
            {canConfirm && course?.versionId && (
                <CourseConfirmation
                    key={course.versionId}
                    rows={[student]}
                    fixedAccountId={student.id}
                    course={{
                        course_id: course.id,
                        version_id: course.versionId,
                        name: course.name,
                        version_number: course.version,
                    }}
                    onClose={() => setConfirmedCourse(undefined)}
                    onSaved={() => void refresh()}
                />
            )}
            {error && (
                <Alert type="warning" title={error} action={<Button onClick={() => void refresh()}>重试读取</Button>} />
            )}
        </>
    );
}
