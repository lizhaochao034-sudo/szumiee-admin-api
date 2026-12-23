// 读取概览的独立只读资源，并在切换统计范围时丢弃旧响应。
import { useEffect, useMemo, useState } from 'react';
import { sameFetch } from '../../shared/http/client';
import { useNavigate } from 'react-router';

// @param path 包含查询范围的同源接口地址，空值表示尚未选定范围。
// @returns 当前范围的数据、读取状态和重试入口。
export function useDashboardRead<T>(path: string | null) {
    const [attempt, setAttempt] = useState(0);
    const key = useMemo(() => ({ path, attempt }), [path, attempt]);
    const [result, setResult] = useState<{ key: typeof key; value?: T; error?: string }>();
    const navigate = useNavigate();

    useEffect(() => {
        if (!path) return;
        const controller = new AbortController();
        const signal = controller.signal;

        async function loadResource(url: string) {
            try {
                const response = await sameFetch(url, { signal });

                if (signal.aborted) return;
                if (response.status === 401) {
                    void navigate('/login', { replace: true });
                    return;
                }

                if (!response.ok) {
                    throw new Error(response.status === 403 ? '没有读取权限' : '服务暂不可用');
                }

                const value: T = await response.json();

                if (!signal.aborted) setResult({ key, value });
            } catch (error) {
                if (!signal.aborted) {
                    setResult({ key, error: error instanceof Error ? error.message : '读取失败' });
                }
            }
        }

        void loadResource(path);
        return () => controller.abort();
    }, [path, key, navigate]);

    // 回到原年度时等待新一轮统计，避免短暂展示之前的人数或错误。
    const current = result?.key === key ? result : undefined;

    return {
        value: current?.value,
        error: current?.error,
        loading: Boolean(path && !current),
        retry: () => setAttempt((value) => value + 1),
    };
}
