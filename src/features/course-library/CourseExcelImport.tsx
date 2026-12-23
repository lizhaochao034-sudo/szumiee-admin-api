// 提供单课 Excel 下载模板、预检预览与替换确认。

import { Alert, Modal, Space, Table } from 'antd';
import { useRef, useState } from 'react';
const templateUrl = '/course-chapter-template.xlsx';
import { preflightCourseExcel } from './courseExcelImport';
import { readCourseWorkbook, type WorkbookChapter } from './courseWorkbook.js';

type Props = {
    courseName: string;
    chapterCount: number;
    currentTaskCount: number;
    onReplace: (rows: WorkbookChapter[]) => void;
    onClose: () => void;
};

// @param props 当前课程、替换范围和本地草稿回调。
// @returns 仅在预检通过后允许替换的对话框。
export default function CourseExcelImport({ courseName, chapterCount, currentTaskCount, onReplace, onClose }: Props) {
    const [rows, setRows] = useState<WorkbookChapter[]>();
    const [status, setStatus] = useState('');
    const [pending, setPending] = useState(false);
    const token = useRef(0);
    const preview = rows && preflightCourseExcel(rows);
    const canReplace = !pending && preview && preview['errors'].length === 0;

    async function loadWorkbook(file: File) {
        const current = ++token.current;
        setRows(undefined);
        setStatus('');
        setPending(true);
        try {
            const parsed = await readCourseWorkbook(file);
            if (current === token.current) setRows(parsed);
        } catch (error) {
            if (current === token.current) setStatus(error instanceof Error ? error.message : '无法读取文件。');
        } finally {
            if (current === token.current) setPending(false);
        }
    }

    return (
        <Modal
            open
            title="Excel单课导入"
            width={720}
            okText="替换当前课程章节"
            cancelText="取消导入"
            okButtonProps={{ className: 'admin-remove-solid', danger: true, disabled: !canReplace }}
            onCancel={() => {
                token.current++;
                onClose();
            }}
            onOk={() => {
                if (canReplace) onReplace(preview['ordered']);
            }}
        >
            <p>表头填写阶段、课程、章节序号、章节名称、本章任务。同一单元格内每行填写一项任务。</p>
            <p>阶段和课程列仅用于读取和预检。导入不会修改课程名称或路线。</p>
            <Space wrap>
                <a href={templateUrl} download="单课章节导入模板.xlsx">
                    下载 Excel 模板
                </a>
                <input
                    type="file"
                    accept=".xlsx"
                    aria-label="选择单课 Excel"
                    onChange={(event) => {
                        const file = event.target.files?.[0];
                        event.target.value = '';
                        if (file) void loadWorkbook(file);
                    }}
                />
            </Space>
            <p role="status">{pending ? '正在预检 Excel…' : canReplace ? '预检通过，可以替换章节。' : ''}</p>
            {status && <Alert type="error" title={status} />}
            {preview && preview['errors'].length > 0 && (
                <Alert
                    type="error"
                    title="预检未通过"
                    description={
                        <ul>
                            {preview['errors'].slice(0, 10).map((error) => (
                                <li key={error}>{error}</li>
                            ))}
                            {preview['errors'].length > 10 && <li>还有 {preview['errors'].length - 10} 项问题。</li>}
                        </ul>
                    }
                />
            )}
            {preview && preview['ordered'].length > 0 && (
                <Table<WorkbookChapter>
                    size="small"
                    rowKey="rowNumber"
                    dataSource={preview['ordered']}
                    pagination={{ pageSize: 20, showSizeChanger: false }}
                    columns={[
                        { title: '序号', dataIndex: 'chapterNo' },
                        { title: '章节', dataIndex: 'chapterName' },
                        { title: '任务数', render: (_, row) => row['tasks'].length },
                    ]}
                />
            )}
            {canReplace && (
                <Alert
                    type="warning"
                    title={
                        '「' +
                        courseName +
                        '」的 ' +
                        chapterCount +
                        ' 章、' +
                        currentTaskCount +
                        ' 项任务将被替换为 ' +
                        preview['ordered'].length +
                        ' 章、' +
                        preview['taskCount'] +
                        ' 项任务。'
                    }
                    description={
                        <>
                            <div>
                                同序号章节保留 ID、要点和参考资料。同序号任务保留 ID，更改任务文字会清空预计用时。
                            </div>
                            {chapterCount > preview['ordered'].length && (
                                <div>
                                    保存后将移除末尾 {chapterCount - preview['ordered'].length}{' '}
                                    章及其任务、要点和资料关联。
                                </div>
                            )}
                            <div>请另点保存草稿以生效。</div>
                        </>
                    }
                />
            )}
        </Modal>
    );
}
