import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findOutOfSync } from '../scripts/sync-shared.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('desktop shared modules are in sync with lib/', () => {
  assert.deepEqual(findOutOfSync(), [], '请运行 npm run sync:shared');
});

test('web and desktop parsers produce identical results', async () => {
  const web = await import('../lib/parser.js');
  const desktop = await import('../desktop/src/shared/parser.js');
  const html = readFileSync(path.join(ROOT, 'test', 'fixtures', 'article.html'), 'utf8');
  const url = 'https://mp.weixin.qq.com/s/fixture';
  assert.deepEqual(desktop.parseWeChatArticle(html, url), web.parseWeChatArticle(html, url));
});

test('front-end assets are compatible with the page CSP', () => {
  for (const file of ['public/index.html', 'desktop/src/renderer/index.html']) {
    const html = readFileSync(path.join(ROOT, file), 'utf8');
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), `${file} has no inline <script>`);
    assert.ok(!/\son[a-z]+\s*=/i.test(html), `${file} has no inline event handlers`);
  }
});
