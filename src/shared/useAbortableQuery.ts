// 按读取轮次隔离结果，在切换条件或卸载时取消旧请求。
import { useEffect, useMemo, useState, type SetStateAction } from 'react';

type QueryResult<T> = { key: string; value?: T; error?: string };

// 同一个键离开后再进入也要重新等待，只有当前轮次能接收保存回执。
// @param key 当前查询键，未启用时传 undefined。
// @param load 接收查询键与取消信号的读取函数，须使用稳定引用。
// @returns 本轮读取结果、独立重试函数和保存成功后的回填函数。
export function useAbortableQuery<T>(key: string | undefined, load: (key: string, signal: AbortSignal) => Promise<T>) {
    const [attempt, setAttempt] = useState(0);
    const request = useMemo(() => ({ key, load, attempt }), [key, load, attempt]);
    const [entry, setEntry] = useState<{ request: typeof request; result: QueryResult<T> }>();

    useEffect(() => {
        const { key, load } = request;

        if (key === undefined) return;
        const controller = new AbortController();

        void load(key, controller.signal)
            .then((value) => {
                if (!controller.signal.aborted) setEntry({ request, result: { key, value } });
            })
            .catch((error: unknown) => {
                if (!controller.signal.aborted) setEntry({ request, result: { key, error: loadErrorMessage(error) } });
            });

        return () => controller.abort();
    }, [request]);

    function retry() {
        setAttempt((value) => value + 1);
    }

    // 写入期间若已切换查询，迟到的回执不能挤掉新一轮的结果。
    function setResult(update: SetStateAction<QueryResult<T> | undefined>) {
        setEntry((current) => {
            if (current?.['request'] !== request) return current;
            const result = typeof update === 'function' ? update(current['result']) : update;

            if (result === undefined) return undefined;
            return result['key'] === key ? { request, result } : current;
        });
    }

    return { result: entry?.['request'] === request ? entry['result'] : undefined, retry, setResult };
}

// 将浏览器网络错误换成可直接展示的提示，保留仓库层已翻译的业务错误。
// @param error 查询被拒绝的原因。
// @returns 可放入现有提示条的文本。
export function loadErrorMessage(error: unknown) {
    return error instanceof Error && !(error instanceof TypeError) ? error.message : '共享数据加载失败，请重试。';
}
