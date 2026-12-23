// 认定筛选选项、证书范围和审核操作。
import { LEVELS } from '../data';

export const stages: Record<string, string> = {
    department_review: '部长初审',
    admin_review: '后台终审',
    completed: '已完成',
};

export const statuses: Record<string, string> = {
    submitted: '待初审',
    minister_approved: '部长已通过',
    processing: '待签发',
    rejected: '已退回或驳回',
    passed: '已获证',
};

export function formatDate(ms: number | null | undefined) {
    return ms == null ? '未提供' : new Date(ms).toLocaleString('zh-CN', { hour12: false });
}

export const auditActions: Record<string, string> = { approve: '终审确认', reject: '终审驳回', return: '退回补充' };

export type CertificateScope = { account: string; level: string };

export const rankOptions = Object.fromEntries(LEVELS.map((rank) => [rank, rank]));
