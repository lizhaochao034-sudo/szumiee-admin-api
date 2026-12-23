// 统一核对申请详情、课程证据及终审资格，旧库明确无关联时保留原流程。
import { useEffect, useState } from 'react';
import { CERT, LEVELS, request, useRead } from './data';

export type Application = {
    application_id: string;
    account_id: string;
    name: string | null;
    school: string | null;
    username?: string | null;
    reviewer_name?: string | null;
    stage: string;
    level: string;
    status: string;
    submitted_at_ms: number | null;
};
type CourseEvidence = {
    course_name: string;
    learning_status: string | null;
    report_result: string | null;
    report_reviewer: string | null;
    teaching_assistant: string | null;
    qualification: string | null;
};
export type Detail = Application & {
    course_evidence?: CourseEvidence[] | null;
    previous_application_id: string | null;
    material_refs: { course_id: string; submission_id: string }[] | null;
    material_status: 'linked' | 'association_unavailable';
    department_review: Snapshot | null;
    admin_review: Snapshot | null;
    rejection: { reason: string; operator_id: string; at_ms: number } | null;
    final_review_audit: {
        action: string;
        reviewer_name: string;
        reason: string | null;
        reviewed_at_ms: number;
        supplement_items: { field: string; description: string }[];
    } | null;
};
type Snapshot = { reviewer_id: string; reviewer_name: string; at_ms: number | null };

type CheckRow = { passed: boolean; message: string };
const changed = '申请信息已变化或不完整，请重新核对';
const ineligible = '当前状态不符合终审条件';
const readFailed = '读取申请详情失败，请返回重试';

function hasText(value: unknown) {
    return typeof value === 'string' && value.trim().length > 0;
}

function isNullableText(value: unknown) {
    return value === null || typeof value === 'string';
}

function isSnapshot(value: Snapshot | null) {
    return (
        value === null ||
        (typeof value?.['reviewer_id'] === 'string' &&
            typeof value['reviewer_name'] === 'string' &&
            (value['at_ms'] === null || Number.isSafeInteger(value['at_ms'])))
    );
}

function hasValidMaterials(record: Detail) {
    const refs = record['material_refs'];
    const courses = record['course_evidence'];

    if (courses != null && (!Array.isArray(courses) || !courses.every(isCourseEvidence))) return false;
    if (record['material_status'] === 'association_unavailable') return refs === null;
    return (
        record['material_status'] === 'linked' &&
        Array.isArray(refs) &&
        refs.length > 0 &&
        refs.every((ref) => hasText(ref?.['course_id']) && hasText(ref['submission_id']))
    );
}

function isCourseEvidence(course: CourseEvidence) {
    return (
        typeof course?.['course_name'] === 'string' &&
        isNullableText(course['learning_status']) &&
        isNullableText(course['report_result']) &&
        isNullableText(course['report_reviewer']) &&
        isNullableText(course['teaching_assistant']) &&
        isNullableText(course['qualification'])
    );
}

function hasValidHistory(record: Detail) {
    const rejection = record['rejection'];
    const audit = record['final_review_audit'];

    return (
        isNullableText(record['previous_application_id']) &&
        isSnapshot(record['department_review']) &&
        isSnapshot(record['admin_review']) &&
        (rejection === null ||
            (typeof rejection?.['reason'] === 'string' &&
                typeof rejection['operator_id'] === 'string' &&
                Number.isSafeInteger(rejection['at_ms']))) &&
        (audit === null ||
            (['approve', 'reject', 'return'].includes(audit?.['action']) &&
                typeof audit['reviewer_name'] === 'string' &&
                isNullableText(audit['reason']) &&
                Number.isSafeInteger(audit['reviewed_at_ms']) &&
                Array.isArray(audit['supplement_items']) &&
                audit['supplement_items'].every((item) => hasText(item?.['field']) && hasText(item['description']))))
    );
}

function applicationPath(id: string) {
    return CERT + 'applications/' + encodeURIComponent(id);
}

async function readApplication(response: Response): Promise<Detail> {
    if (response.status !== 200) throw new Error(changed);
    const record: Detail | null = await response.json().catch(() => null);

    if (
        !record ||
        !hasText(record['application_id']) ||
        !hasText(record['account_id']) ||
        !LEVELS.includes(record['level']) ||
        !['department_review', 'admin_review', 'completed'].includes(record['stage']) ||
        !['submitted', 'minister_approved', 'processing', 'rejected', 'passed'].includes(record['status']) ||
        !isNullableText(record['name']) ||
        !isNullableText(record['school']) ||
        !isNullableText(record['username'] ?? null) ||
        (record['submitted_at_ms'] !== null && !Number.isSafeInteger(record['submitted_at_ms'])) ||
        !hasValidMaterials(record) ||
        !hasValidHistory(record)
    ) {
        throw new Error(changed);
    }

    return record;
}

// @param item 已读取的申请摘要或详情。
// @returns 是否处于后台终审可操作阶段。
export function isReviewable(item: Application) {
    return item['stage'] === 'admin_review' && item['status'] === 'minister_approved';
}

function checkIdentity(record: Detail, id: string, expected?: Application) {
    if (record['application_id'] !== id) return changed;
    if (expected && (record['account_id'] !== expected['account_id'] || record['level'] !== expected['level'])) {
        return changed;
    }
}

// @param id 路由或弹窗指定的申请编号，空值暂停读取。
// @param revision 当前读取轮次。
// @param expected 列表或详情中已确认的学员和等级。
// @param isReview 终审弹窗还需核对当前阶段和状态，详情页保留终态展示。
// @returns 仅向调用方交付核对通过的本轮详情。
export function useApplicationDetail(id: string, revision: number, expected?: Application, isReview = false) {
    const { data, error } = useRead(id ? applicationPath(id) : null, revision, readApplication);

    if (!data) return { error, data: undefined };
    const mismatch = checkIdentity(data, id, expected) || (isReview && !isReviewable(data) ? ineligible : undefined);

    return mismatch ? { error: mismatch, data: undefined } : { data, error: undefined };
}

async function checkApplication(item: Application, signal: AbortSignal): Promise<CheckRow> {
    const id = item['application_id'];

    try {
        const response = await request(applicationPath(id), undefined, 'GET', signal);
        const detail = await readApplication(response);
        const mismatch = checkIdentity(detail, id, item);

        if (mismatch) return { passed: false, message: mismatch };
        if (!isReviewable(detail)) return { passed: false, message: ineligible };
        return { passed: true, message: '符合终审条件' };
    } catch (error) {
        return { passed: false, message: error instanceof Error && error.message === changed ? changed : readFailed };
    }
}

// @param items 打开弹窗时锁定的当批申请，关闭即取消未完成读取。
// @returns 与申请顺序一致的核对结论，全部完成前无结果。
export function useBatchCheck(items: Application[] | undefined) {
    const [check, setCheck] = useState<{ items: Application[]; rows: CheckRow[] }>();

    useEffect(() => {
        if (!items) return;
        const controller = new AbortController();

        void Promise.all(items.map((item) => checkApplication(item, controller.signal))).then((rows) => {
            if (!controller.signal.aborted) setCheck({ items, rows });
        });
        return () => controller.abort();
    }, [items]);

    return check?.['items'] === items ? check?.['rows'] : undefined;
}
