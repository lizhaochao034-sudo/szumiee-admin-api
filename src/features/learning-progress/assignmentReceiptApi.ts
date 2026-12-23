// 教师收讫接口。保留文件校验与版本回读，页面入口由管理员前端设计决定。
import { apiFetch, readDetail } from '../../shared/http/client';

const path = '/learning/assignment-receipts';

export type Receipt = {
    student_id: string;
    course_id: string;
    course_name: string;
    assignment_id: string;
    assignment_name: string;
    submission_id: string;
    revision: string;
    status: 'submitted' | 'minister_approved' | 'processing' | 'passed';
    submitted_at: string;
    receipt_id: string | null;
    received_at: string | null;
    evidence: string | null;
    teacher_name: string | null;
    attempt_no: number | null;
    note: string | null;
    original_name: string | null;
    file_size: number | null;
    reviewer_name: string | null;
    review_comment: string | null;
    reviewed_at: string | null;
};

// 按学员读取当前任课范围内可见的提交及其收讫凭据。
// @param studentId 学员业务账号。
// @param signal 页面离开时可取消读取。
export async function fetchReceipts(studentId: string, signal?: AbortSignal): Promise<Receipt[]> {
    const response = await apiFetch(path + '?' + new URLSearchParams({ student_id: studentId }), { signal });
    if (!response.ok) throw new Error(await readDetail(response, '暂时无法读取作业记录。'));
    const body: { items: Receipt[] } = await response.json();
    if (!Array.isArray(body['items']) || body['items'].some((row) => row['student_id'] !== studentId)) {
        throw new Error('学员与作业记录不符，请重新读取。');
    }
    return body['items'];
}

// 防止混用不同学员、作业或不同轮次的回执。
function sameSubmission(row: Receipt, source: Receipt) {
    return (
        row['student_id'] === source['student_id'] &&
        row['course_id'] === source['course_id'] &&
        row['submission_id'] === source['submission_id'] &&
        row['assignment_id'] === source['assignment_id'] &&
        row['revision'] === source['revision']
    );
}

// 下载前后核对文件标识、类型、名称和长度。
// @param row 教师可见的当前记录。
export async function fetchSubmissionFile(row: Receipt): Promise<Blob> {
    if (!row['original_name']) throw new Error('作业文件不可用，请重新读取。');
    const endpoint = path + '/' + encodeURIComponent(row['submission_id']) + '/file';
    const response = await apiFetch(endpoint, { redirect: 'error' });
    if (!response.ok) throw new Error(await readDetail(response, '作业文件不可用，请重新读取。'));
    const type = response.headers.get('content-type')?.split(';')[0];
    const disposition = response.headers.get('content-disposition') ?? '';
    const name = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
    if (type !== 'application/octet-stream' || !name || decodeURIComponent(name) !== row['original_name']) {
        throw new Error('下载文件与当前作业不符，请重新读取。');
    }
    const blob = await response.blob();
    if (!blob.size || blob.size !== row['file_size']) throw new Error('文件大小不符，请重新读取。');
    return blob;
}

// 按当前修订提交收讫依据，成功后以服务端回读结果为准。
// @param row 未收讫的作业记录。
// @param reason 教师填写的收讫依据。
export async function receiveAssignment(row: Receipt, reason: string): Promise<Receipt[]> {
    const evidence = reason.trim();
    if (!evidence || row['receipt_id']) throw new Error('请核实收讫依据和当前状态。');
    const studentId = row['student_id'];
    const uncertain = '尚未核对收讫结果，请重新读取。';
    const response = await apiFetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            student_id: studentId,
            course_id: row['course_id'],
            submission_id: row['submission_id'],
            expected_revision: row['revision'],
            evidence,
        }),
    });
    if (!response.ok) throw new Error(await readDetail(response, uncertain));
    const saved: Receipt = await response.json();
    if (!sameSubmission(saved, row) || !saved['receipt_id'] || saved['evidence'] !== evidence) {
        throw new Error(uncertain);
    }
    const updated = await fetchReceipts(studentId);
    const current = updated.find((item) => sameSubmission(item, row));
    if (!current || current['receipt_id'] !== saved['receipt_id'] || current['evidence'] !== evidence) {
        throw new Error(uncertain);
    }
    return updated;
}
