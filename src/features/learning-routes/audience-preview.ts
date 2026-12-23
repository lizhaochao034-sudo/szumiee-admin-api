/**
 * @fileoverview 用注入的学习仓储计算路线受众预览，并把学员标识渲染成可核对的中文姓名。
 *
 * 预览依赖仓储的 previewAudience 实现（见 ../learning-data/sharedCourseRepository.ts）。
 * 本模块只负责发起请求、丢弃过期响应和格式化展示，不参与路线保存。
 */

import { useEffect, useState } from 'react';
import type {
    LearningRepository,
    RouteAudience,
    RouteAudienceOptions,
    RouteAudiencePreview,
} from '../learning-data/types';

/**
 * 异步预览的取值结果。
 *
 * 成功时只有 value，失败时只有 error，且错误已转成可直接展示的中文提示。
 */
export type Result<T> = { value: T; error?: never } | { value?: never; error: string };

/**
 * 通过仓储计算路线受众样例，并在请求结束前丢弃过期结果。
 *
 * 结果连同 repo 与 audience 一起缓存，返回前再核对一次两者身份：选择或仓储变化后，
 * 上一次请求的迟到响应不会顶替当前预览。enabled 为假时不发起请求（例如路线尚未加载）。
 *
 * @param repo 提供受众匹配的仓储实现。
 * @param audience 要评估的适用范围，省略表示未限制，由仓储决定结果。
 * @param enabled 是否发起匹配计算。
 * @returns 当前请求的结果或错误；尚未返回或参数已变化时为 undefined。
 */
export function useAudiencePreview(repo: LearningRepository, audience?: RouteAudience, enabled = true) {
    const [result, setResult] = useState<{
        repo: LearningRepository;
        audience?: RouteAudience;
        data: Result<RouteAudiencePreview>;
    }>();
    useEffect(() => {
        if (!enabled) return;
        let active = true;
        // 失败统一转成可展示的中文提示，调用方不需要区分异常类型。
        void repo.previewAudience(audience).then(
            (value) => {
                if (active) setResult({ repo, audience, data: { value } });
            },
            () => {
                if (active) setResult({ repo, audience, data: { error: '无法计算适用学员，请关闭后重试。' } });
            },
        );
        return () => {
            active = false;
        };
    }, [repo, audience, enabled]);
    // 仓储与适用范围仍是当前值时才返回缓存，避免切换路线后短暂显示上一份名单。
    return result?.repo === repo && result.audience === audience ? result.data : undefined;
}

/**
 * 将学员标识转换为可人工核对的名字列表。
 *
 * 名单来自历史受众规则，可能包含已不在学员目录中的标识，因此匹配不到时回退为标识本身。
 *
 * @param ids 保持展示顺序的学员标识。
 * @param options 提供姓名映射的可选学员目录。
 * @returns 以顿号分隔的姓名；列表为空时返回「暂无」。
 */
export function studentNames(ids: string[], options?: RouteAudienceOptions) {
    return ids.map((id) => options?.students.find((student) => student.id === id)?.name ?? id).join('、') || '暂无';
}
