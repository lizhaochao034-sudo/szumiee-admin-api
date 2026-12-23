// 按 #82 当前写包格式校验整批证书，确认条目完整后才交给浏览器保存。
import { crc32 } from '../../shared/crc32';
import { CERT, request } from './data';

const MAX_PDF_BYTES = 5 * 1024 * 1024;
const MAX_BATCH_BYTES = 25 * 1024 * 1024;
const END_BYTES = 22;
const NAME_BYTES = 'certificate-01.pdf'.length;
const LOCAL_BYTES = 30 + NAME_BYTES;
const DIRECTORY_BYTES = 46 + NAME_BYTES;
const TOO_LARGE = '证书文件或批次超出大小限制';
const INCOMPLETE = '证书压缩包内容不完整，请重试。';

function checkArchive(condition: boolean) {
    if (!condition) throw new Error(INCOMPLETE);
}

function hasPdfBoundaries(pdf: Uint8Array) {
    const header = String.fromCharCode(...pdf.subarray(0, 9));
    let end = pdf.length;

    // 跟随 read_signed_pdf 的 bytes.rstrip()，允许末尾换行与 ASCII 空白。
    while (end && (pdf[end - 1] === 32 || (pdf[end - 1] >= 9 && pdf[end - 1] <= 13))) end--;
    return /^%PDF-[0-9]\.[0-9][\r\n]/.test(header) && String.fromCharCode(...pdf.subarray(end - 5, end)) === '%%EOF';
}

// 只识别本接口的单卷 ZIP_STORED，文件名固定为两位序号，无注释、扩展字段和数据描述符。
function verifyArchive(buffer: ArrayBuffer, count: number) {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    const u16 = (offset: number) => view.getUint16(offset, true);
    const u32 = (offset: number) => view.getUint32(offset, true);
    const end = bytes.length - END_BYTES;
    const directory = end - count * DIRECTORY_BYTES;

    checkArchive(directory >= count * LOCAL_BYTES);
    checkArchive(u32(end) === 0x06054b50 && u32(end + 4) === 0 && u16(end + 20) === 0);
    checkArchive(u16(end + 8) === count && u16(end + 10) === count);
    checkArchive(u32(end + 12) === end - directory && u32(end + 16) === directory);
    let local = 0;
    let total = 0;

    for (let index = 0; index < count; index++) {
        const entry = directory + index * DIRECTORY_BYTES;
        const start = local + LOCAL_BYTES;
        const name = 'certificate-' + String(index + 1).padStart(2, '0') + '.pdf';
        const size = u32(entry + 24);
        const crc = u32(entry + 16);

        checkArchive(u32(entry) === 0x02014b50 && u32(entry + 42) === local && start <= directory);
        checkArchive(u32(local) === 0x04034b50 && u32(local + 6) === 0 && u32(entry + 8) === 0);
        checkArchive(u32(local + 26) === NAME_BYTES && u32(entry + 28) === NAME_BYTES && u32(entry + 32) === 0);
        checkArchive(String.fromCharCode(...bytes.subarray(local + 30, start)) === name);
        checkArchive(String.fromCharCode(...bytes.subarray(entry + 46, entry + DIRECTORY_BYTES)) === name);
        checkArchive(u32(local + 14) === crc && u32(local + 18) === size && u32(local + 22) === size);
        checkArchive(u32(entry + 20) === size && start + size <= directory);
        total += size;
        if (size > MAX_PDF_BYTES || total > MAX_BATCH_BYTES) throw new Error(TOO_LARGE);
        const pdf = bytes.subarray(start, start + size);

        checkArchive(hasPdfBoundaries(pdf) && crc32(pdf) === crc);
        local = start + size;
    }

    checkArchive(local === directory);
}

async function readArchive(response: Response, count: number) {
    const mediaType = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
    const disposition = response.headers.get('Content-Disposition') ?? '';
    const attachment = /^attachment\s*;\s*filename\s*=\s*(?:"certificates\.zip"|certificates\.zip)$/i;
    const isAttachment = attachment.test(disposition);

    if (response.status !== 200 || mediaType !== 'application/zip' || !isAttachment) {
        await response.body?.cancel().catch(() => undefined);
        throw new Error('返回内容不是证书 ZIP');
    }
    if (!response.body) throw new Error(INCOMPLETE);

    // 每份文件名分别出现在本地头和中央目录，25 MiB 只计算 PDF 原文。
    const limit = MAX_BATCH_BYTES + END_BYTES + count * (LOCAL_BYTES + DIRECTORY_BYTES);
    const reader = response.body.getReader();
    const chunks: BlobPart[] = [];
    let length = 0;

    try {
        while (true) {
            const { done, value } = await reader.read();

            if (done) break;
            length += value.byteLength;
            if (length > limit) {
                await reader.cancel().catch(() => undefined);
                throw new Error(TOO_LARGE);
            }

            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }

    const blob = new Blob(chunks, { type: 'application/zip' });

    verifyArchive(await blob.arrayBuffer(), count);
    return blob;
}

// @param ids 点击下载时按选择顺序固定的证书 ID。
// @returns 已检查附件头、条目数、大小、PDF 边界和 CRC32 的原始归档。
// @throws 保留 HTTP 拒绝原因，网络或正文中断由用户决定是否重新下载。
export async function fetchCertificateArchive(ids: string[]) {
    try {
        const response = await request(CERT + 'certificate-exports', { certificate_ids: ids });

        return await readArchive(response, ids.length);
    } catch (error) {
        if (error instanceof DOMException && error.name === 'TimeoutError') {
            throw new Error('证书下载超时，请重试。');
        }
        if (error instanceof TypeError || (error instanceof DOMException && error.name === 'AbortError')) {
            throw new Error('证书下载中断，请检查网络后重试。');
        }
        throw error;
    }
}
