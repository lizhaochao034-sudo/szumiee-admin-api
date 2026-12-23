// 管理一个页面读取入口的生命周期，只允许当前读取应用结果。
import { useCallback, useLayoutEffect, useRef } from 'react';

// 用于从事件或写入回执发起的同一类 GET。新读取取代旧读取，卸载后不再发起读取。
// @returns 接收读取函数和结果接收函数。成功应用时返回 true，取消时返回 false，实际读取失败时抛错。
export function useLatestRead() {
    const scope = useRef<{ pending?: AbortController } | null>(null);

    useLayoutEffect(() => {
        const mounted: { pending?: AbortController } = {};

        scope.current = mounted;
        return () => {
            scope.current = null;
            mounted['pending']?.abort();
        };
    }, []);

    return useCallback(async <T>(load: (signal: AbortSignal) => Promise<T>, accept: (value: T) => void) => {
        const mounted = scope.current;

        if (!mounted) return false;
        mounted['pending']?.abort();
        const controller = new AbortController();
        const { signal } = controller;

        mounted['pending'] = controller;
        try {
            const value = await load(signal);

            if (signal.aborted) return false;
            accept(value);
            return true;
        } catch (error) {
            if (signal.aborted) return false;
            throw error;
        } finally {
            if (mounted['pending'] === controller) mounted['pending'] = undefined;
        }
    }, []);
}
