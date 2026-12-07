import test from 'node:test';
import assert from 'node:assert/strict';
import { text } from 'node:stream/consumers';
import {
  ByteLimit, createFetcher, fetchWithValidatedRedirects, originalImageUrl, readTextWithLimit, UpstreamError
} from '../lib/fetcher.js';
import { isResourceHost } from '../lib/security.js';
import { ARTICLE_URL, articleHtml, byteStream, fakeUpstream } from './helpers.js';

const redirect = location => () => new Response(null, { status: 302, headers: { location } });

test('follows allowed redirects and re-validates every hop', async () => {
  const { fetch, calls } = fakeUpstream([
    ['https://mmbiz.qpic.cn/a', redirect('https://mmbiz.qpic.cn/b')],
    ['https://mmbiz.qpic.cn/b', () => new Response('ok')]
  ]);
  const response = await fetchWithValidatedRedirects(fetch, 'https://mmbiz.qpic.cn/a', isResourceHost);
  assert.equal(await response.text(), 'ok');
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.init.redirect === 'manual'));
});

test('blocks redirects to hosts outside the allowlist (SSRF)', async () => {
  for (const target of ['http://127.0.0.1/admin', 'http://169.254.169.254/latest/meta-data', 'file:///etc/passwd']) {
    const { fetch } = fakeUpstream([['https://mmbiz.qpic.cn/a', redirect(target)]]);
    await assert.rejects(fetchWithValidatedRedirects(fetch, 'https://mmbiz.qpic.cn/a', isResourceHost),
      error => error instanceof UpstreamError && error.code === 'REDIRECT_BLOCKED', target);
  }
});

test('stops after too many redirects', async () => {
  const { fetch, calls } = fakeUpstream([[/qpic/, redirect('https://mmbiz.qpic.cn/loop')]]);
  await assert.rejects(fetchWithValidatedRedirects(fetch, 'https://mmbiz.qpic.cn/a', isResourceHost), /重定向次数过多/);
  assert.equal(calls.length, 6);
});

test('returns a redirect without location as-is', async () => {
  const { fetch } = fakeUpstream([[/qpic/, () => new Response(null, { status: 301 })]]);
  const response = await fetchWithValidatedRedirects(fetch, 'https://mmbiz.qpic.cn/a', isResourceHost);
  assert.equal(response.status, 301);
});

test('readTextWithLimit enforces the limit without content-length', async () => {
  await assert.rejects(readTextWithLimit(new Response(byteStream(2048)), 1024), error => error.code === 'TOO_LARGE');
  await assert.rejects(readTextWithLimit(new Response('x', { headers: { 'content-length': '5000' } }), 1024), /页面过大/);
  assert.equal(await readTextWithLimit(new Response('中文内容'), 1024), '中文内容');
  assert.equal(await readTextWithLimit(new Response(null), 1024), '');
});

test('readTextWithLimit decodes multi-byte characters split across chunks', async () => {
  const bytes = Buffer.from('你好世界');
  const stream = new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
      controller.close();
    }
  });
  assert.equal(await readTextWithLimit(new Response(stream), 1024), '你好世界');
});

test('ByteLimit passes data under the limit and fails above it', async () => {
  const limit = new ByteLimit(4);
  const chunks = [];
  limit.on('data', chunk => chunks.push(chunk));
  limit.write(Buffer.from('ab'));
  await new Promise(resolve => limit.once('error', resolve).write(Buffer.from('cde')));
  assert.equal(Buffer.concat(chunks).toString(), 'ab');
});

test('originalImageUrl rewrites qpic size markers only', () => {
  assert.equal(originalImageUrl('https://mmbiz.qpic.cn/a/b/640?wx_fmt=png'), 'https://mmbiz.qpic.cn/a/b/0?wx_fmt=png');
  assert.equal(originalImageUrl('https://mmbiz.qpic.cn/a/b/0?wx_fmt=png'), '');
  assert.equal(originalImageUrl('https://mmbiz.qpic.cn/a/b/c.png'), '');
  assert.equal(originalImageUrl('https://res.wx.qq.com/a/640'), '');
  assert.equal(originalImageUrl('garbage'), '');
});

test('fetchArticleHtml returns html and detects WeChat block pages', async () => {
  const ok = fakeUpstream([[ARTICLE_URL, () => new Response(articleHtml())]]);
  const { html, url } = await createFetcher({ fetch: ok.fetch }).fetchArticleHtml(ARTICLE_URL);
  assert.match(html, /一篇测试文章/);
  assert.equal(url.hostname, 'mp.weixin.qq.com');
  assert.match(ok.calls[0].init.headers['user-agent'], /MicroMessenger/);

  const blocked = fakeUpstream([[ARTICLE_URL, () => new Response('<p>环境异常</p>')]]);
  await assert.rejects(createFetcher({ fetch: blocked.fetch }).fetchArticleHtml(ARTICLE_URL),
    error => error.status === 503 && error.code === 'WECHAT_BLOCKED');
});

test('fetchArticleHtml maps upstream failures to gateway errors', async () => {
  const notFound = fakeUpstream([[ARTICLE_URL, () => new Response('gone', { status: 404 })]]);
  await assert.rejects(createFetcher({ fetch: notFound.fetch }).fetchArticleHtml(ARTICLE_URL),
    error => error.status === 502 && /404/.test(error.message));

  const network = { fetch: async () => { throw new TypeError('fetch failed'); } };
  await assert.rejects(createFetcher(network).fetchArticleHtml(ARTICLE_URL),
    error => error.status === 502 && error.code === 'NETWORK_ERROR');

  await assert.rejects(createFetcher(network).fetchArticleHtml('ftp://example.com/s/x'), error => error.status === 400);
});

test('by default any http(s) article URL is accepted', async () => {
  const { fetch, calls } = fakeUpstream([['https://example.com/post', () => new Response('<title>任意网站</title>')]]);
  const { html, url } = await createFetcher({ fetch }).fetchArticleHtml('https://example.com/post');
  assert.match(html, /任意网站/);
  assert.equal(url.toString(), 'https://example.com/post');
  assert.equal(calls.length, 1);
});

test('short links are expanded and the final article URL is returned', async () => {
  const { fetch, calls } = fakeUpstream([
    ['https://c1n.cn/AbCd', () => new Response(null, { status: 302, headers: { location: ARTICLE_URL } })],
    [ARTICLE_URL, () => new Response(articleHtml())]
  ]);
  const { url, html } = await createFetcher({ fetch }).fetchArticleHtml('https://c1n.cn/AbCd');
  assert.equal(url.toString(), ARTICLE_URL);
  assert.match(html, /一篇测试文章/);
  assert.deepEqual(calls.map(call => call.url), ['https://c1n.cn/AbCd', ARTICLE_URL]);
});

test('strictHosts restores the WeChat-only allowlist', async () => {
  const { fetch, calls } = fakeUpstream([]);
  const fetcher = createFetcher({ fetch, limits: { strictHosts: true } });
  await assert.rejects(fetcher.fetchArticleHtml('https://example.com/s/x'), error => error.status === 400);
  await assert.rejects(fetcher.fetchArticleHtml('https://c1n.cn/AbCd'), error => error.status === 400);
  await assert.rejects(fetcher.fetchResource('https://example.com/a.png'), error => error.status === 400);
  assert.equal(calls.length, 0);
  assert.equal(fetcher.articleHostAllowed('mp.weixin.qq.com'), true);
  assert.equal(createFetcher({ fetch }).articleHostAllowed('example.com'), true);
});

test('fetchArticleHtml retries once after a timeout', async () => {
  let attempts = 0;
  const fetch = async () => {
    attempts += 1;
    if (attempts === 1) throw new DOMException('timed out', 'TimeoutError');
    return new Response(articleHtml());
  };
  await createFetcher({ fetch }).fetchArticleHtml(ARTICLE_URL);
  assert.equal(attempts, 2);

  const alwaysTimeout = async () => { throw new DOMException('timed out', 'TimeoutError'); };
  await assert.rejects(createFetcher({ fetch: alwaysTimeout }).fetchArticleHtml(ARTICLE_URL),
    error => error.status === 504 && error.code === 'TIMEOUT');
});

test('fetchResource prefers the original image and falls back to the given URL', async () => {
  const { fetch, calls } = fakeUpstream([
    ['https://mmbiz.qpic.cn/a/0?wx_fmt=png', () => new Response('nope', { status: 404 })],
    ['https://mmbiz.qpic.cn/a/640?wx_fmt=png', () => new Response('small', { headers: { 'content-type': 'image/png' } })]
  ]);
  const fetcher = createFetcher({ fetch });
  const resource = await fetcher.fetchResource('https://mmbiz.qpic.cn/a/640?wx_fmt=png');
  assert.equal(await text(resource.body), 'small');
  assert.equal(resource.contentType, 'image/png');
  assert.deepEqual(calls.map(call => call.url), ['https://mmbiz.qpic.cn/a/0?wx_fmt=png', 'https://mmbiz.qpic.cn/a/640?wx_fmt=png']);
  assert.equal(calls[0].init.headers.referer, 'https://mp.weixin.qq.com/');

  calls.length = 0;
  await text((await fetcher.fetchResource('https://mmbiz.qpic.cn/a/640?wx_fmt=png', { preferOriginal: false })).body);
  assert.deepEqual(calls.map(call => call.url), ['https://mmbiz.qpic.cn/a/640?wx_fmt=png']);
});

test('fetchResource rejects oversized resources by content-length', async () => {
  const { fetch } = fakeUpstream([[/qpic/, () => new Response('x', { headers: { 'content-length': String(2 * 1024 * 1024) } })]]);
  const fetcher = createFetcher({ fetch, limits: { maxResourceBytes: 1024 * 1024 } });
  await assert.rejects(fetcher.fetchResource('https://mmbiz.qpic.cn/a/b.png'), error => error.status === 413);
});

test('fetchResource times out while waiting for headers', async () => {
  const fetch = (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason));
  });
  const fetcher = createFetcher({ fetch, limits: { resourceTimeoutMs: 30 } });
  await assert.rejects(fetcher.fetchResource('https://mmbiz.qpic.cn/a/b.png'), error => error.status === 504);
});

test('fetchResource honours an external abort signal', async () => {
  const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
  const fetch = (_url, init) => new Promise((_resolve, reject) => {
    if (init.signal.aborted) return reject(abortError());
    init.signal.addEventListener('abort', () => reject(abortError()));
    return undefined;
  });
  const controller = new AbortController();
  const pending = createFetcher({ fetch }).fetchResource('https://mmbiz.qpic.cn/a/b.png', { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, error => error.code === 'ABORTED');
});

test('local and private network addresses are allowed by default', async () => {
  const { fetch, calls } = fakeUpstream([[/127\.0\.0\.1/, () => new Response('local')]]);
  const resource = await createFetcher({ fetch }).fetchResource('http://127.0.0.1:8080/file.txt');
  assert.equal(await text(resource.body), 'local');
  assert.equal(calls.length, 1);
});

test('allowPrivateNetwork: false blocks private targets, including via DNS and redirects', async () => {
  const lookup = async host => [{ address: host === 'internal.test' ? '10.0.0.5' : '203.0.113.7', family: 4 }];
  const { fetch, calls } = fakeUpstream([
    ['https://public.test/jump', () => new Response(null, { status: 302, headers: { location: 'http://192.168.1.1/' } })],
    ['https://public.test/ok', () => new Response('ok')]
  ]);
  const fetcher = createFetcher({ fetch, lookup, limits: { allowPrivateNetwork: false } });
  for (const url of ['http://127.0.0.1/secret', 'http://[::1]/', 'https://internal.test/a', 'https://public.test/jump']) {
    await assert.rejects(fetcher.fetchResource(url), error => error.code === 'PRIVATE_ADDRESS', url);
  }
  assert.equal(await text((await fetcher.fetchResource('https://public.test/ok')).body), 'ok');
  assert.deepEqual(calls.map(call => call.url), ['https://public.test/jump', 'https://public.test/ok']);

  const failing = createFetcher({ fetch, lookup: async () => { throw new Error('ENOTFOUND'); }, limits: { allowPrivateNetwork: false } });
  await assert.rejects(failing.fetchResource('https://nowhere.test/a'), error => error.code === 'DNS_FAILED');
});
