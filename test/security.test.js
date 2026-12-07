import test from 'node:test';
import assert from 'node:assert/strict';
import {
  contentDisposition, createSigner, isArticleHost, isInlineSafeType, isResourceHost, safeUrl, sanitizeFilename
} from '../lib/security.js';

test('article host allowlist is exact', () => {
  assert.equal(isArticleHost('mp.weixin.qq.com'), true);
  assert.equal(isArticleHost('MP.WEIXIN.QQ.COM'), true);
  assert.equal(isArticleHost('weixin.qq.com'), true);
  assert.equal(isArticleHost('evil.mp.weixin.qq.com'), false);
  assert.equal(isArticleHost('mp.weixin.qq.com.evil.com'), false);
  assert.equal(isArticleHost(''), false);
});

test('resource host allowlist matches domain suffixes only', () => {
  for (const host of ['mmbiz.qpic.cn', 'qpic.cn', 'wx.qlogo.cn', 'res.wx.qq.com', 'mat1.gtimg.com', 'wxaurl.cn']) {
    assert.equal(isResourceHost(host), true, host);
  }
  for (const host of ['qpic.cn.evil.com', 'evilqpic.cn', 'qq.com.cn', 'localhost', '127.0.0.1', '169.254.169.254']) {
    assert.equal(isResourceHost(host), false, host);
  }
});

test('safeUrl rejects bad schemes, credentials and foreign hosts with status 400', () => {
  assert.equal(safeUrl('https://mp.weixin.qq.com/s/x', isArticleHost).hostname, 'mp.weixin.qq.com');
  for (const raw of ['not a url', 'file:///etc/passwd', 'https://example.com', 'https://user:pw@mp.weixin.qq.com/s/x', null]) {
    assert.throws(() => safeUrl(raw, isArticleHost), error => error.status === 400 && error.expose === true, String(raw));
  }
});

test('signer accepts valid tokens and rejects tampering', () => {
  const { sign, verify } = createSigner({ secret: 'test-secret' });
  const url = 'https://mmbiz.qpic.cn/a/1';
  const token = sign(url);
  assert.equal(verify(url, token), true);
  assert.equal(verify(`${url}x`, token), false);
  assert.equal(verify(url, `${token}x`), false);
  assert.equal(verify(url, ''), false);
  assert.equal(verify(url, undefined), false);
  assert.equal(verify(url, 'a.b.c'), false);
  assert.equal(verify(url, `zzzzzzzzzzzzz.${token.split('.')[1]}`), false);
  assert.equal(createSigner({ secret: 'other' }).verify(url, token), false);
});

test('signer rejects non-ASCII tokens without throwing', () => {
  const { sign, verify } = createSigner({ secret: 'test-secret' });
  const token = sign('u');
  const [expires, signature] = token.split('.');
  assert.equal(verify('u', `${expires}.${'é'.repeat(signature.length)}`), false);
});

test('signer tokens expire', () => {
  let now = 1_000_000;
  const { sign, verify } = createSigner({ secret: 's', ttlMs: 1000, now: () => now });
  const token = sign('u');
  now += 999;
  assert.equal(verify('u', token), true);
  now += 2;
  assert.equal(verify('u', token), false);
});

test('signer keeps the legacy string-secret signature', () => {
  const { sign, verify } = createSigner('legacy');
  assert.equal(verify('u', sign('u')), true);
});

test('sanitizeFilename produces portable names', () => {
  assert.equal(sanitizeFilename('a:b<c>.jpg'), 'a-b-c-.jpg');
  assert.equal(sanitizeFilename('../../etc/passwd'), '-..-etc-passwd');
  assert.equal(sanitizeFilename('..'), 'resource');
  assert.equal(sanitizeFilename('name. . '), 'name');
  assert.equal(sanitizeFilename('CON'), '_CON');
  assert.equal(sanitizeFilename('nul.txt'), '_nul.txt');
  assert.equal(sanitizeFilename('a\u0000b\u001fc'), 'a-b-c');
  assert.equal(sanitizeFilename(''), 'resource');
  assert.equal(sanitizeFilename(null, 'fallback'), 'fallback');
  assert.equal(Array.from(sanitizeFilename('图'.repeat(300))).length, 100);
  assert.ok(!/[\ud800-\udbff]$/.test(sanitizeFilename(`${'a'.repeat(99)}😀😀`)), 'does not split surrogate pairs');
});

test('contentDisposition encodes UTF-8 names per RFC 5987', () => {
  const header = contentDisposition("图片 (1)'s.jpg");
  assert.match(header, /^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''/);
  assert.ok(!header.split("UTF-8''")[1].includes("'"), 'apostrophe is percent-encoded');
  assert.ok(header.includes('%28') && header.includes('%29'));
  assert.match(contentDisposition('a.png', true), /^inline;/);
  assert.ok(!contentDisposition('a"b\\c.txt').includes('"b'), 'quotes cannot break out of filename');
});

test('only media types may be served inline', () => {
  assert.equal(isInlineSafeType('image/png'), true);
  assert.equal(isInlineSafeType('IMAGE/JPEG; charset=binary'), true);
  assert.equal(isInlineSafeType('video/mp4'), true);
  assert.equal(isInlineSafeType('image/svg+xml'), false);
  assert.equal(isInlineSafeType('text/html'), false);
  assert.equal(isInlineSafeType('application/octet-stream'), false);
  assert.equal(isInlineSafeType(''), false);
});
