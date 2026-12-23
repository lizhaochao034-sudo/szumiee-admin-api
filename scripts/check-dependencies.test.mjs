// 在临时 Git 目录中验证入口、动态导入、分层、循环与导航例外。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

test('Next 入口与依赖规则', (context) => {
    const root = mkdtempSync(join(tmpdir(), 'admin-imports-'));
    context.after(() => rmSync(root, { recursive: true, force: true }));
    execFileSync('git', ['init', '--quiet'], { cwd: root });
    const script = join(root, 'scripts/check-dependencies.mjs');
    mkdirSync(dirname(script));
    copyFileSync(new URL('./check-dependencies.mjs', import.meta.url), script);

    function source(file, code = '') {
        const path = join(root, 'src', file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, code);
    }

    function check(status) {
        const proc = spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8' });
        assert.equal(proc.status, status, proc.stderr || proc.stdout);

        return JSON.parse(proc.stdout);
    }

    source('app/layout.tsx');
    source('app/[[...path]]/page.tsx', "import '@/next/client';");
    source('next/client.tsx', "const page = dynamic(() => import('../admin-pages/Demo'));");
    source('admin-pages/Demo.tsx', "import '../features/demo/index';");
    source('features/demo/index.ts', "import type { X } from './types';");
    source('features/demo/types.ts', "import './index';");
    assert.deepEqual(check(0).noRuntimePath, ['src/features/demo/types.ts']);
    source('features/demo/index.ts', "import '../../admin-pages/Demo';");
    const bad = check(1);
    assert.equal(bad.counts.cycles, 1);
    assert.equal(bad.counts.diagnostics, 2);
    source('features/demo/index.ts', "import '@/missing';");
    assert.equal(check(1).diagnostics[0].specifier, '@/missing');
    source('features/demo/index.ts', 'import(path);');
    assert.equal(check(1).diagnostics[0].kind, 'unsupported');
    source('features/demo/index.ts');
    source('app/navigation.ts');
    const caller = 'features/auth/AccountManagement.tsx';
    const nav = "import '../../app/navigation';";
    source(caller, nav);
    assert.equal(check(0).baseline.length, 1);
    source(caller, [nav, nav].join('\n'));
    assert.equal(check(1).diagnostics[0].line, 2);
});
