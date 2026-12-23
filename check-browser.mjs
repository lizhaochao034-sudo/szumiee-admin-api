// 只在空白页检查浏览器原生信号支持。
import { chromium } from '@playwright/test';
import assert from 'node:assert/strict';

const browser = await chromium.launch();

try {
    const page = await browser.newPage();
    const types = await page.evaluate(() => [typeof AbortSignal.timeout, typeof AbortSignal.any]);

    console.log(browser.version(), types);
    assert.deepEqual(types, ['function', 'function']);
} finally {
    await browser.close();
}
