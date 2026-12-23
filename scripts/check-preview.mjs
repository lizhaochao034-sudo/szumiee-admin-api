// Next 在构建期写入代理地址，预览测试不得复用指向开发库的产物。
import { readFileSync } from 'node:fs';

const manifest = JSON.parse(readFileSync('.next/routes-manifest.json', 'utf8'));
const rules = Object.values(manifest.rewrites).flat();

if (!rules.length || rules.some((rule) => !rule.destination.startsWith('http://127.0.0.1:1/'))) {
    throw new Error('请在独立测试副本执行 ADMIN_API_PROXY_TARGET=http://127.0.0.1:1 npm run build');
}
