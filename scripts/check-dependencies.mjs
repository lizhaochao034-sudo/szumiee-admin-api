// 只读检查本仓库的源码导入方向和应用入口可达性。
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const ENTRIES = ['src/app/layout.tsx', 'src/app/[[...path]]/page.tsx'];
const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/u;
const SPECIFIER = /(['"])([^'"\r\n]+)\1/u;
const SIDE_EFFECT = new RegExp('^[\\t ]*import[ \\t]+' + SPECIFIER.source, 'gmu');
const IMPORT_CLAUSE = /^[\t ]*(?:import|export)\s+([\w$*,{}\s]+?)\s+from\s+/u;
const DECLARATION = new RegExp(IMPORT_CLAUSE.source + SPECIFIER.source.replace('\\1', '\\2'), 'gmu');
const EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs', '.d.ts'];
const IMPORT_CALL = /(?<![\w.$])\b(?:(import\s*\()|import\.meta\.glob\s*\(|require\s*\()/gu;
const LITERAL_ARGUMENT = new RegExp('^\\s*' + SPECIFIER.source + '\\s*\\)', 'u');

// 只允许这四个文件各保留一条到导航模块的静态导入。
const NAVIGATION_CALLERS = [
    'src/features/auth/AccountManagement.tsx',
    'src/features/auth/MemberDetailDialog.tsx',
    'src/features/learning-progress/LearningProgressPage.tsx',
    'src/features/learning-progress/ProgressRoster.tsx',
];

function listFiles() {
    const args = ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'src'];
    const paths = execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });

    return new Set(
        paths
            .split('\0')
            .filter((path) => path.startsWith('src/'))
            .filter((path) => lstatSync(join(ROOT, path), { throwIfNoEntry: false })?.isFile())
            .sort(),
    );
}

function readEdges(path) {
    const content = readFileSync(join(ROOT, path), 'utf8');

    // 遮蔽独立注释时保留换行和长度，便于从序号回查证据。
    const source = content.replace(/^[\t ]*\/\*[\s\S]*?\*\/|^[\t ]*\/\/[^\r\n]*/gmu, (comment) =>
        comment.replace(/[^\r\n]/gu, ' '),
    );
    const edges = [];

    function addEdge(index, kind, specifier = '') {
        const line = source.slice(0, index).split('\n').length;

        edges.push({ path, line, kind, specifier });
    }

    for (const match of source.matchAll(SIDE_EFFECT)) addEdge(match.index, 'static', match[2]);

    for (const match of source.matchAll(DECLARATION)) {
        const [, clause, , imported] = match;
        const bindings = clause?.trim() ?? '';
        const namedTypes = /^\{\s*(?:type\s+\w+(?:\s+as\s+\w+)?\s*,?\s*)+\}$/u.test(bindings);
        const kind = bindings.startsWith('type ') || namedTypes ? 'type' : 'static';

        addEdge(match.index, kind, imported);
    }

    for (const match of source.matchAll(IMPORT_CALL)) {
        const literal = match[1] ? LITERAL_ARGUMENT.exec(source.slice(match.index + match[0].length)) : null;

        if (!literal) {
            addEdge(match.index, 'unsupported', match[0]);
            continue;
        }

        const prefix = source.slice(source.lastIndexOf('\n', match.index) + 1, match.index);
        const kind = /^\s*(?:\w+\??:\s*|type\s+\w+\s*=\s*)$/u.test(prefix) ? 'type' : 'lazy';

        addEdge(match.index, kind, literal[2]);
    }

    // 按源码顺序消费既有例外，后续重复引用定位到实际新增行。
    return edges.sort((first, second) => first['line'] - second['line']);
}

function resolveEdge(edge, files) {
    const { path, specifier } = edge;
    const stem = specifier.replace(/^@\//u, '/src/').split(/[?#]/u)[0];
    const target = stem.startsWith('/src/') ? stem.slice(1) : posix.join(posix.dirname(path), stem);
    const candidates = [
        target,
        ...EXTENSIONS.map((ext) => target + ext),
        ...EXTENSIONS.map((ext) => target + '/index' + ext),
    ];

    return candidates.find((candidate) => files.has(candidate));
}

function group(path) {
    const [, layer, feature] = path.split('/');

    return layer === 'features' ? layer + '/' + feature : layer;
}

function reachFiles(edges) {
    const outgoing = Map.groupBy(
        edges.filter((edge) => edge['kind'] !== 'type'),
        (edge) => edge['path'],
    );
    const reached = new Set(ENTRIES);

    for (const path of reached) {
        for (const edge of outgoing.get(path) ?? []) reached.add(edge['target']);
    }

    return reached;
}

const files = listFiles();
const sources = [...files].filter((path) => CODE.test(path));
for (const entry of ENTRIES) {
    if (!files.has(entry)) throw new Error('未在仓库工作树找到应用入口 ' + entry);
}

const localPrefix = /^(?:\.{1,2}\/|\/src\/|@\/)/u;
const imports = sources
    .flatMap(readEdges)
    .filter((edge) => localPrefix.test(edge['specifier']) || edge['kind'] === 'unsupported');
const edges = imports.map((edge) => ({
    ...edge,
    target: edge['kind'] === 'unsupported' ? undefined : resolveEdge(edge, files),
}));
const unresolved = edges.filter((edge) => !edge['target']);
const resolved = edges.filter((edge) => edge['target']);
const baseline = [];
const remainingNavigationCallers = new Set(NAVIGATION_CALLERS);
const problems = [];
const crossFeature = [];

for (const edge of resolved) {
    const { path, target } = edge;
    const from = group(path);
    const to = group(target);
    const fromFeature = from.startsWith('features/');
    const toFeature = to.startsWith('features/');

    if (fromFeature && toFeature && from !== to) crossFeature.push(edge);
    if (target === 'src/app/navigation.ts' && edge['kind'] === 'static' && remainingNavigationCallers.delete(path)) {
        baseline.push(edge);
    } else if (fromFeature && ['app', 'admin-pages', 'layouts', 'next'].includes(to)) {
        problems.push(edge);
    } else if (from === 'shared' && (toFeature || ['app', 'admin-pages', 'layouts', 'next'].includes(to))) {
        problems.push(edge);
    }
}

// 按运行时边遍历，报告回到栈上节点的路径，纯类型引用不产生运行时循环。
function findCycles(edges) {
    const outgoing = Map.groupBy(
        edges.filter((edge) => edge.kind !== 'type'),
        (edge) => edge.path,
    );
    const visited = new Set();
    const stack = [];
    const cycles = [];

    function visit(path) {
        if (visited.has(path)) return;
        visited.add(path);
        stack.push(path);

        for (const edge of outgoing.get(path) ?? []) {
            const index = stack.indexOf(edge.target);

            if (index < 0) visit(edge.target);
            else cycles.push({ ...edge, cycle: [...stack.slice(index), edge.target] });
        }

        stack.pop();
    }

    for (const path of outgoing.keys()) visit(path);

    return cycles;
}

const cycles = findCycles(resolved);
const reached = reachFiles(resolved);
const noRuntimePath = sources.filter((path) => !path.endsWith('.d.ts') && !reached.has(path));
const diagnostics = [...problems, ...unresolved, ...cycles];
const counts = {
    sources: sources.length,
    cycles: cycles.length,
    localEdges: resolved.length,
    baseline: baseline.length,
    crossFeature: crossFeature.length,
    noRuntimePath: noRuntimePath.length,
    diagnostics: diagnostics.length,
};
const output = { entries: ENTRIES, counts, baseline, noRuntimePath, diagnostics };
if (process.argv.includes('--details')) output['crossFeature'] = crossFeature;

console.log(JSON.stringify(output, null, 2));
if (diagnostics.length) process.exitCode = 1;
