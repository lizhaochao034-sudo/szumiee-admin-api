// 按申请顺序核对终审回执。只有完整匹配的整批结果才能影响页面勾选。
import { isReviewable, type Application } from './applicationDetail';
import { CERT, request } from './data';

export type Decision = 'approve' | 'reject' | 'return';
type ReviewInput = {
    records: Application[];
    decision: Decision;
    reason: string;
    field: string;
    instruction: string;
};
type Outcome = { id: string; status: 'processing' | 'rejected' } | { id: string; error: string };
type ReviewResult = { rows: Outcome[] } | { message: string; requiresReload: boolean };
const unknownResult = '终审结果待核对，请关闭后核对最新申请状态';

function parseOutcome(value: unknown, id: string, decision: Decision): Outcome | undefined {
    if (!value || typeof value !== 'object') return;
    const row = value as Record<string, unknown>;

    if (row['application_id'] !== id) return;
    if ('status_code' in row) {
        if (
            decision !== 'return' &&
            (row['status_code'] === 404 || row['status_code'] === 409) &&
            typeof row['detail'] === 'string' &&
            row['detail'].trim() &&
            !('action' in row) &&
            !('status' in row)
        ) {
            return { id, error: row['detail'] };
        }

        return;
    }

    const status = decision === 'approve' ? 'processing' : 'rejected';

    if (
        row['action'] === decision &&
        row['status'] === status &&
        typeof row['reviewer_id'] === 'string' &&
        typeof row['reviewer_name'] === 'string' &&
        Number.isSafeInteger(row['reviewed_at_ms']) &&
        !('detail' in row)
    ) {
        return { id, status };
    }
}

async function readOutcomes(response: Response, ids: string[], decision: Decision) {
    if (response.status !== 200) return;
    const result = await response.json();
    const items: unknown = decision === 'return' ? [result] : result?.['items'];

    if (!Array.isArray(items) || items.length !== ids.length) return;
    const rows: Outcome[] = [];

    for (const [index, id] of ids.entries()) {
        const row = parseOutcome(items[index], id, decision);

        if (!row) return;
        rows.push(row);
    }

    return rows;
}

// @param input 本次核对通过的申请、决定、审核理由与退回补充项。
// @returns 按提交顺序核实的全部结果，或需要手动修正、回读的原因。不会自动重发。
export async function submitApplicationReview(input: ReviewInput): Promise<ReviewResult> {
    const { records, decision, field } = input;
    const reason = input['reason'].trim();
    const description = input['instruction'].trim();
    const ids = records.map((record) => record['application_id']);
    const isReturn = decision === 'return';

    if (
        !ids.length ||
        ids.length > 50 ||
        new Set(ids).size !== ids.length ||
        !records.every(isReviewable) ||
        (isReturn && ids.length !== 1)
    ) {
        return { message: '请重新核对申请状态', requiresReload: true };
    }

    if ((decision !== 'approve' && !reason) || (isReturn && (!field || !description))) {
        return { message: '请核对终审操作', requiresReload: false };
    }

    const common = { stage: 'admin_review', expected_status: 'minister_approved', reason: reason || null };
    const path = isReturn ? 'applications/' + encodeURIComponent(ids[0]) + '/returns' : 'reviews';
    const body = isReturn
        ? { ...common, supplement_items: [{ field, description }] }
        : { items: ids.map((id) => ({ ...common, application_id: id, decision })) };

    try {
        const response = await request(CERT + path, body);
        const rows = await readOutcomes(response, ids, decision);

        if (rows) return { rows };
    } catch (error) {
        if (error instanceof Error && 'status' in error) {
            const status = error['status'];

            if (status === 422) return { message: error.message, requiresReload: false };
            if (status === 401 || status === 403 || status === 404 || status === 409) {
                return { message: error.message + '，请关闭后核对最新申请状态', requiresReload: true };
            }
        }
    }

    return { message: unknownResult, requiresReload: true };
}
