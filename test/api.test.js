import test from 'node:test';
import assert from 'node:assert/strict';
import { createLogger } from '../lib/logger.js';
import {
  ARTICLE_URL, articleHtml, byteStream, fakeUpstream, memoryLogger, PNG_BYTES, readZip, startTestServer, testConfig
} from './helpers.js';

const IMAGE_A = 'https://mmbiz.qpic.cn/a/640?wx_fmt=png';
const IMAGE_B = 'https://mmbiz.qpic.cn/b/640?wx_fmt=png';

function defaultRoutes(extra = []) {
  return [
    ...extra,
    [ARTICLE_URL, () => new Response(articleHtml({ images: [IMAGE_A, IMAGE_B] }), { headers: { 'content-type': 'text/html' } })],
    [/mmbiz\.qpic\.cn/, () => new Response(PNG_BYTES, { headers: { 'content-type': 'image/png', 'content-length': String(PNG_BYTES.length) } })]
  ];
}

async function withServer(options, run) {
  const upstream = fakeUpstream(options.routes ?? defaultRoutes());
  const server = await startTestServer({ fetch: upstream.fetch, config: options.config, logger: options.logger });
  try { await run(server, upstream); } finally { await server.close(); }
}

async function parse(server) {
  const response = await server.post('/api/parse', { url: ARTICLE_URL });
  assert.equal(response.status, 200);
  return response.json();
}

test('GET /api/health reports status and version', async () => {
  await withServer({}, async ({ base }) => {
    const response = await fetch(`${base}/api/health`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.match(body.version, /^\d+\.\d+\.\d+/);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.ok(response.headers.get('x-request-id'));
  });
});

test('POST /api/parse returns signed, classified resources', async () => {
  await withServer({}, async server => {
    const body = await parse(server);
    assert.equal(body.article.title, '一篇测试文章');
    assert.equal(body.article.publishedAt, '2023-11-14T22:13:20.000Z');
    assert.equal(body.total, 3);
    assert.deepEqual(body.counts, { head: 1, card: 0, image: 2, video: 0, audio: 0, file: 0 });
    for (const item of body.resources) {
      assert.match(item.token, /^[0-9a-z]+\.[\w-]+$/);
      assert.ok(item.downloadUrl.startsWith('/api/resource?'));
      assert.ok(item.previewUrl.endsWith('&inline=1'));
    }
  });
});

test('POST /api/parse validates input and maps upstream errors', async () => {
  const routes = [
    ['https://mp.weixin.qq.com/s/blocked', () => new Response('<p>访问过于频繁</p>')],
    ['https://mp.weixin.qq.com/s/gone', () => new Response('', { status: 404 })],
    ['https://mp.weixin.qq.com/s/huge', () => new Response(byteStream(3 * 1024 * 1024))],
    ['https://mp.weixin.qq.com/s/redirect', () => new Response(null, { status: 302, headers: { location: 'ftp://127.0.0.1/' } })]
  ];
  const config = testConfig({ maxArticleBytes: 1024 * 1024 });
  await withServer({ routes, config }, async server => {
    const cases = [
      [{ url: 'javascript:alert(1)' }, 400],
      [{ url: 'not a url' }, 400],
      [{}, 400],
      [{ url: 'https://mp.weixin.qq.com/s/blocked' }, 503],
      [{ url: 'https://mp.weixin.qq.com/s/gone' }, 502],
      [{ url: 'https://mp.weixin.qq.com/s/huge' }, 502],
      [{ url: 'https://mp.weixin.qq.com/s/redirect' }, 502]
    ];
    for (const [payload, status] of cases) {
      const response = await server.post('/api/parse', payload);
      const body = await response.json();
      assert.equal(response.status, status, JSON.stringify(payload));
      assert.equal(typeof body.error, 'string');
      assert.ok(body.code);
      assert.ok(body.requestId);
    }
  });
});

test('POST /api/parse expands short links and reports the final article URL', async () => {
  const routes = defaultRoutes([['https://c1n.cn/AbCd', () => new Response(null, { status: 302, headers: { location: ARTICLE_URL } })]]);
  await withServer({ routes }, async server => {
    const response = await server.post('/api/parse', { url: 'https://c1n.cn/AbCd' });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.article.sourceUrl, ARTICLE_URL);
    assert.equal(body.article.title, '一篇测试文章');
    assert.equal(body.total, 3);
  });
});

test('STRICT_HOSTS mode rejects non-WeChat links', async () => {
  await withServer({ config: testConfig({ strictHosts: true }) }, async server => {
    const response = await server.post('/api/parse', { url: 'https://c1n.cn/AbCd' });
    assert.equal(response.status, 400);
  });
});

test('malformed or oversized JSON gets a JSON error, not an HTML stack trace', async () => {
  await withServer({}, async server => {
    const bad = await server.post('/api/parse', '{bad');
    assert.equal(bad.status, 400);
    assert.match(bad.headers.get('content-type'), /application\/json/);
    assert.equal((await bad.json()).code, 'INVALID_JSON');

    const big = await server.post('/api/download', JSON.stringify({ resources: [], pad: 'x'.repeat(2 * 1024 * 1024) }));
    assert.equal(big.status, 413);
    assert.equal((await big.json()).code, 'PAYLOAD_TOO_LARGE');
  });
});

test('GET /api/resource streams the original image with safe headers', async () => {
  await withServer({}, async (server, upstream) => {
    const { resources } = await parse(server);
    const image = resources.find(item => item.url === IMAGE_A);
    upstream.calls.length = 0;
    const response = await fetch(`${server.base}${image.downloadUrl}`);
    assert.equal(response.status, 200);
    assert.ok(Buffer.from(await response.arrayBuffer()).equals(PNG_BYTES));
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.match(response.headers.get('content-disposition'), /^attachment; filename="_+-01\.png"; filename\*=UTF-8''/);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.match(response.headers.get('content-security-policy'), /sandbox/);
    assert.deepEqual(upstream.calls.map(call => call.url), ['https://mmbiz.qpic.cn/a/0?wx_fmt=png'], 'downloads use the original');

    upstream.calls.length = 0;
    const preview = await fetch(`${server.base}${image.previewUrl}`);
    await preview.arrayBuffer();
    assert.match(preview.headers.get('content-disposition'), /^inline;/);
    assert.deepEqual(upstream.calls.map(call => call.url), [IMAGE_A], 'previews use the compressed image');
  });
});

test('GET /api/resource rejects bad tokens, including non-ASCII ones', async () => {
  await withServer({}, async ({ base }) => {
    const url = encodeURIComponent(IMAGE_A);
    for (const token of ['', 'abc', `${'1'.repeat(8)}.${'é'.repeat(43)}`]) {
      const response = await fetch(`${base}/api/resource?url=${url}&token=${encodeURIComponent(token)}`);
      assert.equal(response.status, 403, token);
      assert.equal((await response.json()).code, 'INVALID_TOKEN');
    }
  });
});

test('GET /api/resource never serves upstream HTML inline', async () => {
  const routes = defaultRoutes([[/evil/, () => new Response('<script>alert(1)</script>', { headers: { 'content-type': 'text/html' } })]]);
  const html = articleHtml({ images: [], extra: '<a href="https://res.wx.qq.com/evil/a.pdf">x</a>' });
  routes.splice(1, 1, [ARTICLE_URL, () => new Response(html)]);
  await withServer({ routes }, async server => {
    const { resources } = await parse(server);
    const file = resources.find(item => item.type === 'file');
    const response = await fetch(`${server.base}${file.downloadUrl}&inline=1`);
    await response.arrayBuffer();
    assert.match(response.headers.get('content-disposition'), /^attachment;/);
    assert.match(response.headers.get('content-security-policy'), /default-src 'none'.*sandbox/);
  });
});

// 回归测试：旧版本中，缺少 content-length 的超大资源会抛出未处理的 error 事件，导致整个进程崩溃。
test('an oversized resource without content-length fails the request but not the server', async () => {
  const config = testConfig({ maxResourceBytes: 1024 * 1024 });
  const routes = defaultRoutes([[/a\/0/, () => new Response(byteStream(3 * 1024 * 1024), { headers: { 'content-type': 'image/png' } })]]);
  await withServer({ routes, config }, async server => {
    const { resources } = await parse(server);
    const image = resources.find(item => item.url === IMAGE_A);
    const response = await fetch(`${server.base}${image.downloadUrl}`);
    await assert.rejects(response.arrayBuffer(), 'body is cut off');
    const health = await fetch(`${server.base}/api/health`);
    assert.equal(health.status, 200, 'server is still alive');
  });
});

test('an upstream connection error mid-stream does not crash the server', async () => {
  const failing = () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(10)); },
    pull(controller) { controller.error(new Error('ECONNRESET')); }
  }));
  await withServer({ routes: defaultRoutes([[/a\/0/, failing]]) }, async server => {
    const { resources } = await parse(server);
    const image = resources.find(item => item.url === IMAGE_A);
    // 连接可能在响应头发出前或发出后被断开，两种情况客户端都应看到失败。
    await assert.rejects(async () => (await fetch(`${server.base}${image.downloadUrl}`)).arrayBuffer());
    await assert.rejects(async () => (await server.post('/api/download', { resources: [image] })).arrayBuffer());
    assert.equal((await fetch(`${server.base}/api/health`)).status, 200);
  });
});

test('POST /api/download returns a ZIP with unique names and a failure manifest', async () => {
  const routes = defaultRoutes([[/b\//, () => new Response('gone', { status: 404 })]]);
  await withServer({ routes }, async server => {
    const { resources } = await parse(server);
    const picked = resources.map(({ url, token }) => ({ url, token, name: 'same.png' }));
    const response = await server.post('/api/download', { resources: picked });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/zip');
    const files = readZip(Buffer.from(await response.arrayBuffer()));
    assert.deepEqual(Object.keys(files).sort(), ['same (2).png', 'same.png', '未能下载的资源.txt'].sort());
    assert.match(files['未能下载的资源.txt'].toString(), /404/);
  });
});

test('POST /api/download validates selections and tokens', async () => {
  const config = testConfig({ maxArchiveItems: 2 });
  await withServer({ config }, async server => {
    const empty = await server.post('/api/download', { resources: [] });
    assert.equal(empty.status, 400);
    const tooMany = await server.post('/api/download', { resources: [{}, {}, {}] });
    const junk = await server.post('/api/download', { resources: ['str', { url: 5 }] });
    assert.equal(junk.status, 403);
    assert.equal(tooMany.status, 400);
    assert.equal((await tooMany.json()).code, 'TOO_MANY_ITEMS');
    const forged = await server.post('/api/download', { resources: [{ url: IMAGE_A, token: 'x' }, null] });
    assert.equal(forged.status, 403);
  });
});

test('rate limits parse requests per client', async () => {
  const config = testConfig({ rateLimitMax: 2, rateLimitWindowMs: 60_000 });
  await withServer({ config }, async server => {
    const statuses = [];
    for (let i = 0; i < 3; i += 1) statuses.push((await server.post('/api/parse', { url: ARTICLE_URL })).status);
    assert.deepEqual(statuses, [200, 200, 429]);
    const limited = await server.post('/api/parse', { url: ARTICLE_URL });
    assert.ok(Number(limited.headers.get('retry-after')) > 0);
    assert.equal((await limited.json()).code, 'RATE_LIMITED');
  });
});

test('serves the page with security headers and 404s unknown API routes as JSON', async () => {
  await withServer({}, async ({ base }) => {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /WeGet/);
    const csp = page.headers.get('content-security-policy');
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(page.headers.get('x-powered-by'), null);

    const spa = await fetch(`${base}/some/page`);
    assert.equal(spa.status, 200);
    await spa.text();

    for (const [method, path] of [['GET', '/api/nope'], ['POST', '/api/nope'], ['DELETE', '/anything']]) {
      const response = await fetch(`${base}${path}`, { method });
      assert.equal(response.status, 404, `${method} ${path}`);
      assert.equal((await response.json()).code, 'NOT_FOUND');
    }
  });
});

test('accepts a safe incoming request id and logs requests as JSON', async () => {
  const sink = memoryLogger();
  const logger = createLogger({ level: 'info', stream: sink.stream });
  await withServer({ logger }, async ({ base }) => {
    const response = await fetch(`${base}/api/health`, { headers: { 'x-request-id': 'trace-123' } });
    await response.json();
    assert.equal(response.headers.get('x-request-id'), 'trace-123');
    const unsafe = await fetch(`${base}/api/health`, { headers: { 'x-request-id': 'bad id\nwith newline'.replace('\n', ' ') } });
    await unsafe.json();
    assert.notEqual(unsafe.headers.get('x-request-id'), 'bad id with newline');
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  const entry = sink.lines.find(line => line.msg === 'request' && line.requestId === 'trace-123');
  assert.ok(entry, 'request was logged');
  assert.equal(entry.status, 200);
  assert.equal(entry.path, '/api/health');
});

test('does not leak internal error details', async () => {
  const sink = memoryLogger();
  const logger = createLogger({ level: 'error', stream: sink.stream });
  const routes = [[ARTICLE_URL, () => { throw new TypeError('secret internal detail'); }]];
  await withServer({ routes, logger }, async server => {
    const response = await server.post('/api/parse', { url: ARTICLE_URL });
    const body = await response.json();
    assert.equal(response.status, 502);
    assert.ok(!JSON.stringify(body).includes('secret internal detail'));
  });
});
