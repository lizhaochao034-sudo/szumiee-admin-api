// 仅在浏览器测试中提供工作簿依赖，正式服务不暴露源码。
import { stripTypeScriptTypes } from 'node:module';
import { test, expect } from './isolatedTest';
import { readFile } from 'node:fs/promises';

test('成员开户 Excel 模板读取表头、姓名和保留前导零的学号', async ({ page }) => {
    const modules = [
        ['features/auth/memberWorkbook.ts', 'features/auth/memberWorkbook.ts'],
        ['features/course-library/courseWorkbook', 'features/course-library/courseWorkbook.js'],
        ['shared/crc32', 'shared/crc32.ts'],
    ] as const;

    for (const [url, file] of modules) {
        const source = await readFile(new URL('../../src/' + file, import.meta.url), 'utf8');
        const body = file.endsWith('.ts') ? stripTypeScriptTypes(source) : source;

        await page.route('**/src/' + url, (route) => route.fulfill({ contentType: 'text/javascript', body }));
    }

    await page.goto('/favicon.svg');
    const bytes = await readFile(new URL('./fixtures/member-import.xlsx', import.meta.url));
    const rows = await page.evaluate(async (contents) => {
        const { readMemberWorkbook } = await import('/src/features/auth/memberWorkbook.ts');
        return readMemberWorkbook(new File([new Uint8Array(contents)], 'members.xlsx'));
    }, Array.from(bytes));

    expect(rows).toEqual([['测试成员', '深圳大学', '生物医学工程', '2026级', '00001234', '']]);
});
