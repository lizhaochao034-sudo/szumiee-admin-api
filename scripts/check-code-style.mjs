// 只读检查自有 JavaScript 和 TypeScript 的物理行宽及文件末尾换行。
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const MAX_LINE_LENGTH = 120;
const SOURCE_EXTENSION = /\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/u;
const SOURCE_ROOT = /^(?:src\/|tests\/|scripts\/|[^/]+$)/u;

function listSourceFiles() {
    const paths = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
        cwd: ROOT,
        encoding: 'utf8',
    });

    return [...new Set(paths.split('\0'))]
        .filter((path) => SOURCE_ROOT.test(path) && SOURCE_EXTENSION.test(path))
        .filter((path) => lstatSync(join(ROOT, path), { throwIfNoEntry: false })?.isFile())
        .sort();
}

function inspectSource(content) {
    const lines = content.split('\n');
    const lineCount = content ? lines.length - Number(content.endsWith('\n')) : 0;
    const issues = [];

    lines.slice(0, lineCount).forEach((line, index) => {
        const length = [...line].length;

        if (length > MAX_LINE_LENGTH) {
            issues.push([index + 1, 'line-length', length + ' 字符，拆为不超过 120 字符的行']);
        }
    });

    if (content && !(content.endsWith('\n') && !content.endsWith('\n\n'))) {
        issues.push([lineCount, 'eof-blank-line', '末尾保留恰好一个换行']);
    }

    return { lineCount, issues };
}

const { values, positionals } = parseArgs({
    options: { summary: { type: 'boolean' }, check: { type: 'boolean' } },
    allowPositionals: true,
});
const allFiles = listSourceFiles();
const files = positionals.length ? [...new Set(positionals)].sort() : allFiles;

for (const path of files) {
    if (!allFiles.includes(path)) {
        console.error('不在源码扫描范围内：' + path);
        process.exit(2);
    }
}

const totals = { 'line-length': 0, 'eof-blank-line': 0 };
const sizes = [];
let affected = 0;

for (const path of files) {
    const content = readFileSync(join(ROOT, path), 'utf8').replace(/\r\n?/gu, '\n');
    const { lineCount, issues } = inspectSource(content);

    sizes.push({ path, lineCount });
    affected += Number(issues.length > 0);

    for (const [line, rule, remedy] of issues) {
        totals[rule] += 1;

        if (!values['summary']) {
            console.log(path + ':' + line + ': ' + rule + ' — ' + remedy);
        }
    }
}

console.log(JSON.stringify({ files: files.length, affected, ...totals }));
console.log('最长文件（物理行）：' + JSON.stringify(sizes.sort((a, b) => b.lineCount - a.lineCount).slice(0, 5)));

if (values['check'] && affected > 0) {
    process.exitCode = 1;
}
