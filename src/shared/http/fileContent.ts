// 核对二进制响应与选中的文件信息，完整读取后才交给预览或浏览器下载。
type ExpectedFile = { filename: string; size_bytes?: number };

function matchesDisposition(response: Response, filename: string, expected: 'inline' | 'attachment') {
    const disposition = response.headers.get('Content-Disposition') ?? '';
    const match = /^(attachment|inline)\s*;\s*filename\*=UTF-8''([^;\s]+)$/i.exec(disposition);

    if (!match || match[1].toLowerCase() !== expected) return false;
    try {
        // 这里是响应头，文件名中的加号不能按表单空格解码。
        return decodeURIComponent(match[2]) === filename;
    } catch {
        return false;
    }
}

// @param request 业务模块负责发出请求和处理已知的 HTTP 拒绝。
// @param file 当前文件的原名和已知长度，历史版本没有长度时只要求非空。
// @param imageType 预览时要求的图片类型，下载时省略。
// @returns 已核对响应头、正文和长度的二进制数据。
export async function readFileContent(request: () => Promise<Response>, file: ExpectedFile, imageType?: string) {
    const isPreview = imageType !== undefined;
    const expectedType = imageType ?? 'application/octet-stream';
    const action = isPreview ? '预览' : '下载';

    try {
        const response = await request();
        const mediaType = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();

        if (
            response.status !== 200 ||
            mediaType !== expectedType ||
            !matchesDisposition(response, file['filename'], isPreview ? 'inline' : 'attachment')
        ) {
            await response.body?.cancel().catch(() => undefined);
            throw new Error(action + '响应与所选资料不符，请重新读取后重试。');
        }
        const blob = await response.blob();

        if (!blob.size || (file['size_bytes'] !== undefined && file['size_bytes'] !== blob.size)) {
            throw new Error(action + '内容不完整，请重试。');
        }

        return blob;
    } catch (error) {
        // 连接建立后正文仍可能被中断，明确的 HTTP 拒绝沿用服务端反馈。
        if (error instanceof DOMException && error.name === 'TimeoutError') {
            throw new Error(action + '超时，请重试。');
        }
        if (error instanceof TypeError || (error instanceof DOMException && error.name === 'AbortError')) {
            throw new Error(action + '中断，请检查网络后重试。');
        }
        throw error;
    }
}

// @param request 读取当前文件下载响应的业务请求。
// @param file 浏览器应保存的原始文件名与已知长度。
// @returns 发起下载后完成，临时对象地址延迟释放。
export async function downloadAttachment(request: () => Promise<Response>, file: ExpectedFile) {
    const blob = await readFileContent(request, file);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');

    link.href = url;
    link.download = file['filename'];
    try {
        link.click();
    } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 15000);
    }
}
