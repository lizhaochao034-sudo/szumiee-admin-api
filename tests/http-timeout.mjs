// 用临时回环服务验证请求超时及取消，不使用管理端环境配置。
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { sameFetch } from '../src/shared/http/client.ts';

async function startServer(t, handle) {
    const server = createServer(handle);

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
        server.close();
        server.closeAllConnections();
    });
    return 'http://127.0.0.1:' + server.address().port;
}

function delayEnd(response) {
    const timer = setTimeout(() => response.end('late'), 1200);

    response.on('close', () => clearTimeout(timer));
}

test('等待响应头超时后不重复提交', { timeout: 4000 }, async (t) => {
    let count = 0;
    const url = await startServer(t, (request, response) => {
        count += 1;
        delayEnd(response);
    });

    await assert.rejects(sameFetch(url, { method: 'POST', timeoutMs: 300 }), { name: 'TimeoutError' });
    assert.equal(count, 1);
});

test('正文停止传输时仍受时限约束', { timeout: 4000 }, async (t) => {
    const url = await startServer(t, (request, response) => {
        response.write('partial');
        delayEnd(response);
    });
    const response = await sameFetch(url, { timeoutMs: 300 });

    assert.equal(response.status, 200);
    await assert.rejects(response.text(), { name: 'TimeoutError' });
});

test('主动取消正文读取时保留取消原因', { timeout: 4000 }, async (t) => {
    const controller = new AbortController();
    const url = await startServer(t, (request, response) => {
        response.write('partial');
        delayEnd(response);
    });
    const response = await sameFetch(url, { signal: controller.signal, timeoutMs: 2000 });
    const pending = response.text();

    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
});

test('超时后新请求仍能读取正常正文和业务拒绝', { timeout: 4000 }, async (t) => {
    const url = await startServer(t, (request, response) => {
        if (request.url === '/slow') return delayEnd(response);
        response.statusCode = request.url === '/conflict' ? 409 : 200;
        response.end(JSON.stringify({ status: response.statusCode }));
    });

    await assert.rejects(sameFetch(url + '/slow', { timeoutMs: 300 }), { name: 'TimeoutError' });
    for (const [path, status] of [
        ['/ok', 200],
        ['/conflict', 409],
    ]) {
        const response = await sameFetch(url + path);

        assert.equal(response.status, status);
        assert.deepEqual(await response.json(), { status });
    }
});

test('连续分块传输允许总耗时超过空闲时限，保留 ZIP 响应头和字节', { timeout: 4000 }, async (t) => {
    // 空 ZIP 的中央目录结束记录，附带两个二进制注释字节。
    const archive = Buffer.alloc(24);

    archive.writeUInt32LE(0x06054b50);
    archive.writeUInt16LE(2, 20);
    archive.writeUInt16LE(0xff80, 22);
    const url = await startServer(t, (request, response) => {
        response.setHeader('Content-Type', 'application/zip');
        response.setHeader('Content-Disposition', 'attachment; filename="sample.zip"');
        response.write(archive.subarray(0, 4));
        let offset = 4;
        const timer = setInterval(() => {
            response.write(archive.subarray(offset, offset + 4));
            offset += 4;
            if (offset === archive.length) response.end();
        }, 100);

        response.on('close', () => clearInterval(timer));
    });
    const response = await sameFetch(url + '/content', { timeoutMs: 300 });
    const file = await response.blob();

    assert.equal(response.headers.get('Content-Disposition'), 'attachment; filename="sample.zip"');
    assert.equal(file.type, 'application/zip');
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), archive);
});

test('JSON 正文停滞会超时，空响应仍保留状态和地址', { timeout: 4000 }, async (t) => {
    const url = await startServer(t, (request, response) => {
        if (request.url === '/empty') {
            response.writeHead(204);
            return response.end();
        }

        response.setHeader('Content-Type', 'application/json; charset=utf-8');
        response.write('{');
        delayEnd(response);
    });
    const slow = await sameFetch(url, { timeoutMs: 300 });

    await assert.rejects(slow.json(), { name: 'TimeoutError' });
    const empty = await sameFetch(url + '/empty', { method: 'POST' });

    assert.equal(empty.status, 204);
    assert.equal(empty.url, url + '/empty');
    assert.equal(await empty.text(), '');
});

test('提交后连接中断与服务端拒绝可区分，写入均不重发', { timeout: 4000 }, async (t) => {
    const calls = [];
    const url = await startServer(t, (request, response) => {
        calls.push([request.method, request.url]);
        if (request.url === '/disconnect') return response.destroy();

        response.writeHead(503, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ detail: '服务暂不可用' }));
    });
    const options = { method: 'POST', timeoutMs: 1500 };

    await assert.rejects(sameFetch(url + '/disconnect', options), { name: 'TypeError' });

    const reply = await sameFetch(url + '/unavailable', options);

    assert.equal(reply.status, 503);
    assert.deepEqual(await reply.json(), { detail: '服务暂不可用' });
    assert.deepEqual(calls, [
        ['POST', '/disconnect'],
        ['POST', '/unavailable'],
    ]);
});

test('收到提交后主动取消等待，服务端连接关闭且不重发', { timeout: 4000 }, async (t) => {
    const controller = new AbortController();
    const closed = Promise.withResolvers();
    let count = 0;
    const url = await startServer(t, (request, response) => {
        count += 1;
        response.once('close', closed.resolve);
        controller.abort();
    });
    const options = { method: 'POST', signal: controller.signal, timeoutMs: 1500 };

    await assert.rejects(sameFetch(url, options), { name: 'AbortError' });
    await closed.promise;
    assert.equal(count, 1);
});

test('同一时限下分别核对响应头、批量回执、慢上传和分块下载', { timeout: 12000 }, async (t) => {
    const timeoutMs = 600;
    const block = Buffer.alloc(4096, 7);
    const requests = [];
    const closed = Promise.withResolvers();
    const arrivals = [];
    let received = 0;
    const url = await startServer(t, (request, response) => {
        requests.push(request.url);
        if (request.url === '/upload') {
            request.on('data', (data) => {
                received += data.length;
                arrivals.push(Math.round(performance.now()));
            });
            response.once('close', closed.resolve);
            request.once('end', () => response.end('complete'));
            return;
        }

        if (request.url === '/download') {
            let sent = 0;
            const timer = setInterval(() => {
                response.write(block);
                sent += 1;
                if (sent === 12) response.end();
            }, 100);

            response.once('close', () => clearInterval(timer));
            return;
        }

        if (request.url === '/batch') {
            const chunks = [];

            request.on('data', (chunk) => chunks.push(chunk));
            request.once('end', () => {
                const size = JSON.parse(Buffer.concat(chunks).toString()).length;

                response.setHeader('Content-Type', 'application/json');
                setTimeout(() => response.end(JSON.stringify({ size })), 200);
            });
            return;
        }

        response.end('ok');
    });
    const start = performance.now();
    const ordinary = await sameFetch(url + '/ordinary', { timeoutMs });

    assert.equal(await ordinary.text(), 'ok');
    t.diagnostic('普通请求 ms=' + Math.round(performance.now() - start));

    const batchStart = performance.now();
    const body = JSON.stringify(Array.from({ length: 50 }, (_, index) => index));
    const batch = await sameFetch(url + '/batch', { method: 'POST', body, timeoutMs });

    assert.deepEqual(await batch.json(), { size: 50 });
    t.diagnostic('合成批量 ms=' + Math.round(performance.now() - batchStart));

    // 分块间隔小于时限，整次上传超过时限。主动结束生成器，避免取消后继续供数。
    let stopped = false;
    async function* sendBlocks() {
        for (let index = 0; index < 12; index++) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            if (stopped) return;
            yield block;
        }
    }

    const uploadStart = performance.now();
    const upload = { method: 'POST', body: sendBlocks(), duplex: 'half', timeoutMs };

    try {
        await assert.rejects(sameFetch(url + '/upload', upload), { name: 'TimeoutError' });
    } finally {
        stopped = true;
    }

    await closed.promise;
    const elapsed = Math.round(performance.now() - uploadStart);
    const lastGap = Math.round(performance.now()) - arrivals.at(-1);

    t.diagnostic('上传至关闭 ms=' + elapsed + ' 收到字节=' + received + ' 最末间隔 ms=' + lastGap);
    assert.ok(received >= 2 * block.length && received < 12 * block.length);
    assert.ok(lastGap < timeoutMs);

    const downloadStart = performance.now();
    const download = await sameFetch(url + '/download', { timeoutMs });
    const bytes = Buffer.from(await download.arrayBuffer());
    const duration = Math.round(performance.now() - downloadStart);

    t.diagnostic('下载 ms=' + duration + ' 收到字节=' + bytes.length);
    assert.ok(duration > timeoutMs);
    assert.deepEqual(bytes, Buffer.alloc(12 * block.length, 7));
    assert.deepEqual(requests, ['/ordinary', '/batch', '/upload', '/download']);
});
