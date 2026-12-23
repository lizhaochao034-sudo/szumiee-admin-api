// 沿用最终原型的离线工作簿读取器，保留压缩与工作表的安全上限。
import { crc32 } from '../../shared/crc32';

const LIMIT = Object.freeze({
    file: 10 * 1024 * 1024,
    total: 40 * 1024 * 1024,
    entry: 16 * 1024 * 1024,
    entries: 256,
    rows: 5000,
    cells: 30000,
    text: 32767,
    strings: 100000,
    tasks: 200,
});
const HEADERS = ['阶段', '课程', '章节序号', '章节名称', '本章任务'];
const MAIN = [
    'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
    'http://purl.oclc.org/ooxml/spreadsheetml/main',
];
const REL = [
    'http://schemas.openxmlformats.org/package/2006/relationships',
    'http://purl.oclc.org/ooxml/package/relationships',
];
const fail = (message) => {
    throw new Error('Excel格式错误：' + message);
};

function decode(bytes) {
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        fail('XML或ZIP文件名不是有效UTF-8。');
    }
}
function elements(node, name) {
    return Array.from(node.getElementsByTagNameNS('*', name));
}
function children(node, name) {
    return Array.from(node.children).filter((n) => n.localName === name && n.namespaceURI === node.namespaceURI);
}
function xml(bytes, root, namespaces) {
    const text = decode(bytes);
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) fail('不支持包含DTD或实体声明的XML。');
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (
        elements(doc, 'parsererror').length ||
        !doc.documentElement ||
        doc.documentElement.localName !== root ||
        !namespaces.includes(doc.documentElement.namespaceURI)
    )
        fail('XML结构无效：' + root + '。');
    return doc.documentElement;
}
function hasControlCharacter(text) {
    return Array.from(text).some((character) => character.charCodeAt(0) < 32);
}

function pathOf(base, target) {
    if (!target || /[\\?#]/.test(target) || hasControlCharacter(target) || /^[a-z][a-z0-9+.-]*:/i.test(target))
        fail('包含不支持的工作簿关系路径。');
    const parts = target.startsWith('/') ? [] : base.split('/').slice(0, -1);
    for (const p of target.split('/')) {
        if (!p || p === '.') continue;
        if (p === '..') {
            if (!parts.length) fail('工作簿关系路径越界。');
            parts.pop();
        } else parts.push(p);
    }
    return parts.join('/');
}
async function unzip(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
        size = bytes.length;
    const u16 = (p) => view.getUint16(p, true),
        u32 = (p) => view.getUint32(p, true);
    if (size < 22 || u32(0) !== 0x04034b50) fail('请选择真实的.xlsx文件（不支持CSV、.xls或加密文件）。');
    let end = -1;
    for (let p = size - 22; p >= Math.max(0, size - 65557); p--)
        if (u32(p) === 0x06054b50 && p + 22 + u16(p + 20) === size) {
            end = p;
            break;
        }
    if (end < 0) fail('ZIP目录缺失或文件已损坏。');
    const count = u16(end + 10),
        dirSize = u32(end + 12),
        dirOffset = u32(end + 16);
    if (
        u16(end + 4) ||
        u16(end + 6) ||
        u16(end + 8) !== count ||
        count === 65535 ||
        dirSize === 0xffffffff ||
        dirOffset === 0xffffffff
    )
        fail('不支持分卷或ZIP64文件。');
    if (!count || count > LIMIT.entries || dirOffset + dirSize !== end) fail('ZIP目录异常或条目超过256个。');
    const entries = new Map();
    let p = dirOffset,
        total = 0;
    const spans = [];
    for (let i = 0; i < count; i++) {
        if (p + 46 > end || u32(p) !== 0x02014b50) fail('ZIP目录条目损坏。');
        const flags = u16(p + 8),
            method = u16(p + 10),
            crc = u32(p + 16),
            packed = u32(p + 20),
            raw = u32(p + 24),
            nl = u16(p + 28),
            xl = u16(p + 30),
            cl = u16(p + 32),
            offset = u32(p + 42);
        if (p + 46 + nl + xl + cl > end) fail('ZIP目录长度无效。');
        const name = decode(bytes.subarray(p + 46, p + 46 + nl));
        if (flags & 0x2041 || ![0, 8].includes(method)) fail('ZIP已加密或压缩方式不受支持。');
        if (u16(p + 34) || packed === 0xffffffff || raw === 0xffffffff || offset === 0xffffffff)
            fail('不支持分卷或ZIP64条目。');
        if (
            !name ||
            name.includes('\\') ||
            hasControlCharacter(name) ||
            name.startsWith('/') ||
            name.split('/').some((x) => x === '..' || x === '.') ||
            entries.has(name)
        )
            fail('ZIP包含无效或重复路径。');
        total += raw;
        if (raw > LIMIT.entry || total > LIMIT.total) fail('解压数据超过限制（单文件16 MiB，总量40 MiB）。');
        if (offset + 30 > dirOffset || u32(offset) !== 0x04034b50) fail('ZIP本地条目损坏。');
        const localNameLength = u16(offset + 26),
            localExtra = u16(offset + 28),
            start = offset + 30 + localNameLength + localExtra;
        if (
            start + packed > dirOffset ||
            u16(offset + 6) !== flags ||
            u16(offset + 8) !== method ||
            decode(bytes.subarray(offset + 30, offset + 30 + localNameLength)) !== name
        )
            fail('ZIP目录与文件内容不一致。');
        if (!(flags & 8) && (u32(offset + 14) !== crc || u32(offset + 18) !== packed || u32(offset + 22) !== raw))
            fail('ZIP本地长度或校验信息不一致。');
        spans.push([offset, start + packed]);
        entries.set(name, { method, crc, packed, raw, start });
        p += 46 + nl + xl + cl;
    }
    if (p !== dirOffset + dirSize) fail('ZIP目录长度不匹配。');
    spans.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < spans.length; i++) if (spans[i][0] < spans[i - 1][1]) fail('ZIP条目重叠。');
    let actual = 0;
    return async (name) => {
        const e = entries.get(name);
        if (!e) fail('缺少工作簿组件：' + name + '。');
        const input = bytes.subarray(e.start, e.start + e.packed);
        let output;
        if (e.method === 0) {
            if (e.packed !== e.raw) fail('ZIP存储长度异常。');
            output = input;
        } else {
            let stream;
            try {
                stream = new DecompressionStream('deflate-raw');
            } catch {
                fail('当前浏览器不支持离线DEFLATE解压，请使用新版Chrome、Edge或Firefox。');
            }
            const reader = new Blob([input]).stream().pipeThrough(stream).getReader();
            const chunks = [];
            let length = 0;
            try {
                while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    length += value.length;
                    if (length > e.raw || length > LIMIT.entry || actual + length > LIMIT.total) {
                        await reader.cancel();
                        fail('实际解压数据超过限制。');
                    }
                    chunks.push(value);
                }
            } catch (error) {
                if (error.message && error.message.startsWith('Excel格式错误：')) throw error;
                fail('DEFLATE压缩内容损坏。');
            }
            output = new Uint8Array(length);
            let at = 0;
            for (const chunk of chunks) {
                output.set(chunk, at);
                at += chunk.length;
            }
        }
        actual += output.length;
        if (actual > LIMIT.total || output.length !== e.raw || crc32(output) !== e.crc)
            fail('ZIP长度或CRC32校验失败。');
        return output;
    };
}
function relationships(root, base) {
    const map = new Map();
    for (const r of children(root, 'Relationship')) {
        const id = r.getAttribute('Id'),
            type = r.getAttribute('Type') || '',
            external = r.getAttribute('TargetMode');
        if (!id || map.has(id)) fail('工作簿关系ID缺失或重复。');
        map.set(id, {
            type,
            external: !!external && external !== 'Internal',
            target: r.getAttribute('Target'),
            base,
        });
    }
    return map;
}
const relationIs = (relation, type) =>
    relation &&
    [
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships/',
        'http://purl.oclc.org/ooxml/officeDocument/relationships/',
    ].some((prefix) => relation.type === prefix + type);
function relatedPath(r) {
    if (r.external) fail('不支持外部工作簿关系。');
    return pathOf(r.base, r.target);
}
function richText(node) {
    return elements(node, 't')
        .filter((n) => n.namespaceURI === node.namespaceURI && !n.closest('rPh'))
        .map((n) => n.textContent || '')
        .join('');
}
function checkedText(value, where) {
    if (value.length > LIMIT.text) fail(where + '超过32767字符。');
    return value;
}
// 读取单工作表并按表头返回单元格，供课程和成员导入共用安全边界。
export async function readWorkbookRows(file, expectedHeaders = HEADERS) {
    try {
        if (!file || typeof file.arrayBuffer !== 'function' || !Number.isFinite(file.size))
            fail('请传入File或Blob对象。');
        if (file.name && !/\.xlsx$/i.test(file.name)) fail('仅支持.xlsx文件。');
        if (file.size > LIMIT.file || file.size < 22) fail('文件为空或超过10 MiB。');
        if (typeof DOMParser === 'undefined') fail('当前环境缺少浏览器DOMParser。');
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (bytes.length !== file.size) fail('文件读取长度异常。');
        const get = await unzip(bytes);
        const types = xml(await get('[Content_Types].xml'), 'Types', [
            'http://schemas.openxmlformats.org/package/2006/content-types',
        ]);
        if (
            !children(types, 'Override').some(
                (n) =>
                    n.getAttribute('ContentType') ===
                    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
            )
        )
            fail('不是标准.xlsx工作簿（不支持宏文件）。');
        const packageRels = relationships(xml(await get('_rels/.rels'), 'Relationships', REL), '');
        const office = Array.from(packageRels.values()).filter((r) => relationIs(r, 'officeDocument'));
        if (office.length !== 1) fail('工作簿入口缺失或不唯一。');
        const workbookPath = relatedPath(office[0]);
        const workbook = xml(await get(workbookPath), 'workbook', MAIN);
        const relPath = workbookPath.replace(/([^/]+)$/, '_rels/$1.rels');
        const rels = relationships(xml(await get(relPath), 'Relationships', REL), workbookPath);
        const sheetGroups = children(workbook, 'sheets'),
            sheets = sheetGroups.flatMap((n) => children(n, 'sheet'));
        if (sheets.length !== 1) fail('仅支持一个工作表，请删除其他工作表后导入。');
        if (sheets[0].getAttribute('state') && sheets[0].getAttribute('state') !== 'visible') fail('工作表必须可见。');
        const id =
            sheets[0].getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') ||
            sheets[0].getAttributeNS('http://purl.oclc.org/ooxml/officeDocument/relationships', 'id');
        const sheetRel = rels.get(id);
        if (!relationIs(sheetRel, 'worksheet')) fail('唯一工作表不是可导入的数据工作表。');
        const stringRels = Array.from(rels.values()).filter((r) => relationIs(r, 'sharedStrings'));
        if (stringRels.length > 1) fail('共享字符串组件重复。');
        let strings = [];
        if (stringRels.length) {
            const sst = xml(await get(relatedPath(stringRels[0])), 'sst', MAIN);
            const items = children(sst, 'si');
            if (items.length > LIMIT.strings) fail('共享字符串超过100000条。');
            strings = items.map((n) => checkedText(richText(n), '共享字符串'));
        }
        const sheet = xml(await get(relatedPath(sheetRel)), 'worksheet', MAIN);
        if (elements(sheet, 'mergeCell').length) fail('不支持合并单元格，请取消合并后导入。');
        if (elements(sheet, 'f').length) fail('工作表包含公式，请粘贴为纯文本或数值后导入。');
        const data = children(sheet, 'sheetData');
        if (data.length !== 1) fail('缺少唯一的sheetData。');
        const xmlRows = children(data[0], 'row');
        if (xmlRows.length > LIMIT.rows + 1) fail('工作表超过5000条数据行（含空白行计数）。');
        let header = null,
            cellCount = 0,
            previousRow = 0;
        const result = [];
        for (const row of xmlRows) {
            const rowNumber = Number(row.getAttribute('r'));
            if (!Number.isInteger(rowNumber) || rowNumber < 1 || rowNumber <= previousRow || rowNumber > 1048576)
                fail('行号缺失、重复或顺序无效。');
            previousRow = rowNumber;
            const values = new Map();
            let previousColumn = -1;
            for (const cell of children(row, 'c')) {
                if (++cellCount > LIMIT.cells) fail('工作表超过30000个单元格。');
                const ref = cell.getAttribute('r') || '',
                    match = /^([A-Z]{1,3})([1-9]\d*)$/.exec(ref);
                if (!match || Number(match[2]) !== rowNumber) fail('单元格坐标无效：' + ref + '。');
                let col = 0;
                for (const c of match[1]) col = col * 26 + c.charCodeAt(0) - 64;
                col--;
                if (col > 16383 || col <= previousColumn) fail('单元格列号重复、越界或顺序无效。');
                previousColumn = col;
                const type = cell.getAttribute('t') || 'n',
                    vs = children(cell, 'v');
                if (vs.length > 1) fail(ref + '包含多个值。');
                let value = vs.length ? vs[0].textContent || '' : '';
                if (type === 's') {
                    if (!/^\d+$/.test(value) || Number(value) >= strings.length) fail(ref + '共享字符串索引无效。');
                    value = strings[Number(value)];
                } else if (type === 'inlineStr') {
                    const is = children(cell, 'is');
                    if (is.length > 1) fail(ref + '内联字符串无效。');
                    value = is.length ? richText(is[0]) : '';
                } else if (type === 'e') fail(ref + '包含Excel错误值。');
                else if (!['n', 'b', 'str', 'd'].includes(type)) fail(ref + '单元格类型不受支持。');
                if (type === 'b' && value && !['0', '1'].includes(value)) fail(ref + '布尔值无效。');
                if (type === 'n' && value && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value))
                    fail(ref + '数值无效。');
                values.set(col, checkedText(value, ref).replace(/\r\n?/g, '\n').trim());
            }
            if (!Array.from(values.values()).some(Boolean)) continue;
            if (!header) {
                header = expectedHeaders.map((name) => {
                    const matches = Array.from(values).filter(([, v]) => v.replace(/^\uFEFF/, '') === name);
                    if (matches.length !== 1) fail('表头“' + name + '”' + (matches.length ? '重复' : '缺失') + '。');
                    return matches[0][0];
                });
                continue;
            }
            const fields = header.map((col) => values.get(col) || '');
            if (!fields.some(Boolean)) continue;
            result.push({ rowNumber, fields });
            if (result.length > LIMIT.rows) fail('数据超过5000条。');
        }
        if (!header) fail('没有找到表头。');
        return result;
    } catch (error) {
        if (error instanceof Error && error.message.startsWith('Excel格式错误：')) throw error;
        fail('无法读取文件，请确认文件完整并另存为标准.xlsx。');
    }
}

// 读取工作簿并返回含 Excel 行号的原始章节行。
export async function readCourseWorkbook(file) {
    const rows = await readWorkbookRows(file);
    return rows.map(({ rowNumber, fields }) => {
        const tasks = fields[4].split('\n').map((task) => task.trim()).filter(Boolean);
        if (tasks.length > LIMIT.tasks) fail('第' + rowNumber + '行任务超过200条。');
        return {
            rowNumber,
            stage: fields[0],
            course: fields[1],
            chapterNo: fields[2],
            chapterName: fields[3],
            tasks,
        };
    });
}
