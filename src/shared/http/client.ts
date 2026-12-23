/**
 * @fileoverview 同源管理 API 的统一请求入口。
 *
 * 业务请求都挂在 /api/auth 下，Cookie 由浏览器同源携带，前端不保存令牌；
 * 本模块只负责拼路径、统一同源与缓存策略、解析标准错误体，业务语义留在各域模块。
 */

/** 管理 API 的固定前缀，与后端 app/main.py 的挂载点一致。 */
export const API_BASE = '/api/auth';

type HttpOptions = RequestInit & { timeoutMs?: number };

/** 会话失效后统一的落点。 */
export const LOGIN_PATH = '/login';

/**
 * 发出已经带完整路径的同源请求。
 *
 * 默认携带 Cookie 并禁用缓存（身份、目录都以服务端为准），调用方传入的 init 覆盖默认值；
 * 已经拼好 `/api/auth` 前缀的调用方（例如详情弹窗的 endpoint 属性）直接用这个函数。
 *
 * @param url 完整请求路径。
 * @param init 请求体、方法、取消信号等标准选项。
 * @returns 原始响应，由调用方决定状态码分支与正文解析。
 * @throws 网络中断或请求被浏览器拒绝时抛出 fetch 异常。
 */
export async function sameFetch(url: string, init: HttpOptions = {}): Promise<Response> {
    const { timeoutMs = 300_000, signal, ...options } = init;
    const controller = new AbortController();
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const expire = () => controller.abort(new DOMException('请求超时', 'TimeoutError'));
    const timer = setTimeout(expire, timeoutMs);
    let response: Response;

    try {
        response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options, signal: combined });
    } finally {
        clearTimeout(timer);
    }

    if (response.status === 401 && typeof window !== 'undefined') {
        window.dispatchEvent(new Event('admin-session-check'));
    }

    // 浏览器可能为空响应提供空流，这些状态不允许构造带正文的 Response。
    if (!response.body || [204, 205, 304].includes(response.status) || options.method?.toUpperCase() === 'HEAD') {
        return response;
    }

    // JSON 沿用浏览器的解析方法和原始响应信息，读取期间保留取消与超时。
    if (response.headers.get('content-type')?.toLowerCase().includes('json')) {
        const readJson = response.json.bind(response);

        response.json = async () => {
            const reading = setTimeout(expire, timeoutMs);

            try {
                return await readJson();
            } finally {
                clearTimeout(reading);
            }
        };
        return response;
    }

    const reader = response.body.getReader();

    // 仅在消费者等待下一块数据时计时，保留流的背压和主动取消。
    const body = new ReadableStream<Uint8Array>(
        {
            async pull(stream) {
                const idle = setTimeout(expire, timeoutMs);

                try {
                    const chunk = await reader.read();

                    if (chunk.done) stream.close();
                    else stream.enqueue(chunk.value);
                } catch (error) {
                    stream.error(combined.aborted ? combined.reason : error);
                } finally {
                    clearTimeout(idle);
                }
            },
            cancel(reason) {
                return reader.cancel(reason);
            },
        },
        { highWaterMark: 0 },
    );

    return new Response(body, response);
}

/**
 * 发出业务路径请求，自动补上管理 API 前缀。
 *
 * @param path 业务路径，例如 '/me' 或 'learning/courses'；前导斜杠缺省时自动补上，实际请求 /api/auth/me。
 * @param init 请求体、方法、取消信号等标准选项。
 * @returns 原始响应，由调用方决定状态码分支与正文解析。
 */
export function apiFetch(path: string, init: HttpOptions = {}): Promise<Response> {
    const suffix = path.startsWith('/') ? path : '/' + path;
    return sameFetch(API_BASE + suffix, init);
}

/**
 * 读取标准错误体中的说明文案。
 *
 * 服务端业务拒绝统一返回 {"detail": "..."}；正文不是 JSON、detail 缺失或不是字符串时用兜底文案。
 *
 * @param response 已完成的响应，调用方通常只在 !ok 时使用。
 * @param fallback 缺少 detail 时展示的兜底文案。
 * @returns 可直接放进提示条的文本。
 */
export async function readDetail(response: Response, fallback: string): Promise<string> {
    const body: unknown = await response.json().catch(() => null);
    const detail = typeof body === 'object' && body !== null ? (body as { detail?: unknown }).detail : undefined;
    return typeof detail === 'string' && detail ? detail : fallback;
}
