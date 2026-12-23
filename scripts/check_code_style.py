"""只读检查 Python 自有源码的块缩进、中文说明和行尾分号。"""

import argparse
import ast
from collections import Counter
import io
import json
from pathlib import Path
import re
import subprocess
import tokenize

ROOT = Path(__file__).resolve().parents[1]
SOURCE_ROOTS = {'app', 'migrations', 'scripts', 'tests'}
HAN_CHARACTER = re.compile(r'[\u3400-\u9fff]')
RULES = {
    'module-header': '文件头补一句中文职责说明',
    'function-docstring': '公开函数首行补中文 docstring',
    'indentation': '块缩进每级使用 4 个空格',
    'trailing-semicolon': '删除行尾分号',
    'syntax': '先修复解析错误',
}


def listSourceFiles():
    """列出已跟踪和未忽略的新 Python 文件。"""
    output = subprocess.check_output(
        ['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
        cwd=ROOT,
    )
    paths = set(output.decode('utf-8').split('\0'))
    return sorted(
        path for path in paths
        if path.partition('/')[0] in SOURCE_ROOTS
        and path.endswith('.py')
        and not (ROOT / path).is_symlink()
        and (ROOT / path).is_file()
    )


def hasModuleHeader(tree, lines):
    """识别模块 docstring 或正文前的中文注释。"""
    if HAN_CHARACTER.search(ast.get_docstring(tree) or ''):
        return True

    for line in lines:
        if not line.strip():
            continue

        if not line.lstrip().startswith('#'):
            break

        if HAN_CHARACTER.search(line):
            return True

    return False


def inspectSource(path):
    """按路径检查源码并返回物理行数及带行号的命中。"""
    with tokenize.open(ROOT / path) as source:
        content = source.read()

    lines = content.split('\n')
    lineCount = len(lines) - int(content.endswith('\n') or not content)
    issues = []

    try:
        tree = ast.parse(content, filename=path)
        tokens = list(tokenize.generate_tokens(io.StringIO(content).readline))
    except (SyntaxError, tokenize.TokenError) as error:
        line = error.lineno if isinstance(error, SyntaxError) else error.args[1][0]
        return lineCount, [(line or 1, 'syntax', str(error))]

    if content.strip() and not hasModuleHeader(tree, lines):
        issues.append((1, 'module-header', RULES['module-header']))

    if path.startswith(('app/', 'scripts/')):
        for node in tree.body:
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) or node.name.startswith('_'):
                continue

            if not HAN_CHARACTER.search(ast.get_docstring(node) or ''):
                issues.append((node.lineno, 'function-docstring', node.name + '，' + RULES['function-docstring']))

    indents = ['']
    for index, token in enumerate(tokens):
        if token.type == tokenize.INDENT:
            if token.string != indents[-1] + ' ' * 4:
                issues.append((token.start[0], 'indentation', RULES['indentation']))

            indents.append(token.string)
        elif token.type == tokenize.DEDENT:
            indents.pop()
        elif token.type == tokenize.OP and token.string == ';':
            if tokens[index + 1].type in (tokenize.COMMENT, tokenize.NEWLINE, tokenize.NL, tokenize.ENDMARKER):
                issues.append((token.start[0], 'trailing-semicolon', RULES['trailing-semicolon']))

    return lineCount, sorted(issues)


def runAudit():
    """解析选项、打印统计并按检查模式返回退出状态。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--summary', action='store_true', help='仅打印统计')
    parser.add_argument('--check', action='store_true', help='有命中时退出码为 1')
    parser.add_argument('paths', nargs='*', help='只扫描列出的仓库相对文件路径')
    args = parser.parse_args()
    allFiles = listSourceFiles()
    files = sorted(set(args.paths)) if args.paths else allFiles
    unknownPaths = sorted(set(files).difference(allFiles))

    if unknownPaths:
        parser.error('不在源码扫描范围内：' + ', '.join(unknownPaths))

    totals = Counter(dict.fromkeys(RULES, 0))
    affected = 0
    sizes = []

    for path in files:
        lineCount, issues = inspectSource(path)
        sizes.append((path, lineCount))
        affected += bool(issues)

        for line, rule, remedy in issues:
            totals[rule] += 1

            if not args.summary:
                print(f'{path}:{line}: {rule} — {remedy}')

    print(json.dumps({'files': len(files), 'affected': affected, **totals}))
    sizes.sort(key=lambda item: -item[1])
    print('最长文件（物理行）：' + json.dumps(sizes[:5], ensure_ascii=False))
    return int(totals['syntax'] > 0 or (args.check and affected > 0))


if __name__ == '__main__':
    raise SystemExit(runAudit())
