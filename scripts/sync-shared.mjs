#!/usr/bin/env node
/**
 * Web 版与桌面版共用同一套解析、安全、抓取和打包逻辑，源文件在 lib/。
 * 桌面端安装包只打包 desktop/ 目录，所以需要把共享模块复制到 desktop/src/shared/。
 *
 *   node scripts/sync-shared.mjs          复制共享模块
 *   node scripts/sync-shared.mjs --check  只检查是否同步（CI 和测试使用），不同步时退出码为 1
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SHARED_MODULES = ['parser.js', 'security.js', 'local.js', 'fetcher.js', 'archive.js'];
export const TARGET_DIR = path.join(ROOT, 'desktop', 'src', 'shared');

export function expectedContent(name) {
  const source = readFileSync(path.join(ROOT, 'lib', name), 'utf8').replace(/\r\n/g, '\n');
  return `// 此文件由 scripts/sync-shared.mjs 从 lib/${name} 生成，请修改源文件后运行 npm run sync:shared。\n${source}`;
}

export function findOutOfSync() {
  return SHARED_MODULES.filter(name => {
    const target = path.join(TARGET_DIR, name);
    return !existsSync(target) || readFileSync(target, 'utf8').replace(/\r\n/g, '\n') !== expectedContent(name);
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  if (process.argv.includes('--check')) {
    const stale = findOutOfSync();
    if (stale.length) {
      console.error(`desktop/src/shared 与 lib 不一致：${stale.join(', ')}。请运行 npm run sync:shared`);
      process.exit(1);
    }
    console.log('desktop/src/shared 已与 lib 同步');
  } else {
    mkdirSync(TARGET_DIR, { recursive: true });
    for (const name of SHARED_MODULES) writeFileSync(path.join(TARGET_DIR, name), expectedContent(name));
    console.log(`已同步 ${SHARED_MODULES.length} 个共享模块到 desktop/src/shared`);
  }
}
