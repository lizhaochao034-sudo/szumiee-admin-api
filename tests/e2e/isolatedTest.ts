// 让漏过页面拦截的同源 API 请求在所属用例中失败，避免误访问代理。
import { expect, test as base } from '@playwright/test';

export { expect };
export type { Page, Route } from '@playwright/test';

export const test = base.extend({
    context: async ({ context, baseURL }, runTest) => {
        const missed: string[] = [];
        const origin = new URL(baseURL!).origin;

        await context.route(
            (url) => url.origin === origin && url.pathname.startsWith('/api/'),
            async (route) => {
                const request = route.request();

                missed.push(request.method() + ' ' + new URL(request.url()).pathname);
                await route.abort('failed');
            },
        );
        await runTest(context);
        expect(missed, '存在未处理的同源 API 请求').toEqual([]);
    },
});
