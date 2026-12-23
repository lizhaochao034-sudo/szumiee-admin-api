// 验证课程模板下载、离线预检和取消导入不改变未保存草稿。
import { readFile } from 'node:fs/promises';
import { openCourseResources } from './courseResources';
import { expect, test } from './isolatedTest';

// 同时修改模板入口的两个 CRC 字段，保持目录与本地头一致，让读取器实际核对解压后的字节。
function changeExpectedCrc(template: Buffer) {
    const bytes = Buffer.from(template);
    const footer = bytes.lastIndexOf('PK\x05\x06');

    expect(footer).toBeGreaterThan(0);
    let entry = bytes.readUInt32LE(footer + 16);

    while (entry < footer) {
        expect(bytes.readUInt32LE(entry)).toBe(0x02014b50);
        const nameLength = bytes.readUInt16LE(entry + 28);
        const name = bytes.toString('utf8', entry + 46, entry + 46 + nameLength);

        if (name === '[Content_Types].xml') {
            const local = bytes.readUInt32LE(entry + 42);

            expect(bytes.readUInt32LE(local)).toBe(0x04034b50);
            bytes[entry + 16] ^= 1;
            bytes[local + 14] ^= 1;
            return bytes;
        }

        entry += 46 + nameLength + bytes.readUInt16LE(entry + 30) + bytes.readUInt16LE(entry + 32);
    }

    throw new Error('课程模板缺少内容类型入口');
}

test('课程模板预检拒绝 CRC 不符，重选原件可预览，取消导入保留草稿且不写入', async ({ page }) => {
    const errors: string[] = [];
    const writes: string[] = [];

    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => {
        if (request.method() !== 'GET') writes.push(request.method() + ' ' + new URL(request.url()).pathname);
    });
    await openCourseResources(page);
    await page.getByRole('button', { name: 'Excel单课导入', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Excel单课导入' });
    const input = dialog.getByLabel('选择单课 Excel');
    const replace = dialog.getByRole('button', { name: '替换当前课程章节' });

    await expect(replace).toBeDisabled();
    const waiting = page.waitForEvent('download');

    await dialog.getByRole('link', { name: '下载 Excel 模板' }).click();
    const saved = await waiting;
    const name = saved.suggestedFilename();
    const buffer = await readFile(await saved.path());
    const mimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const example = dialog.getByText('示例章节', { exact: true });

    expect(name).toBe('单课章节导入模板.xlsx');
    await input.setInputFiles({ name, buffer, mimeType });
    await expect(example).toBeVisible();
    await expect(replace).toBeEnabled();
    await input.setInputFiles({ name, buffer: changeExpectedCrc(buffer), mimeType });
    await expect(dialog.getByText(/CRC32校验失败/)).toBeVisible();
    await expect(example).toHaveCount(0);
    await expect(replace).toBeDisabled();
    await input.setInputFiles({ name, buffer, mimeType });
    await expect(example).toBeVisible();
    await expect(replace).toBeEnabled();
    await expect(dialog.getByText(/CRC32校验失败/)).toHaveCount(0);
    await dialog.getByRole('button', { name: '取消导入' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByLabel('课程名称', { exact: true })).toHaveValue('未保存课程名');
    expect({ errors, writes }).toEqual({ errors: [], writes: [] });
});
