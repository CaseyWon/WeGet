import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { createNameAllocator, FAILURE_MANIFEST_NAME, writeArchive } from '../lib/archive.js';
import { createFetcher } from '../lib/fetcher.js';
import { byteStream, fakeUpstream, PNG_BYTES, readZip } from './helpers.js';

function archiveTo(options) {
  const output = new PassThrough();
  const bytes = buffer(output);
  const result = writeArchive({ output, maxResourceBytes: 50 * 1024 * 1024, ...options });
  return { result, bytes };
}

test('name allocator removes duplicates case-insensitively', () => {
  const allocate = createNameAllocator();
  assert.deepEqual(['a.png', 'A.png', 'a.png', 'noext', 'noext', 'x/y.png'].map(allocate),
    ['a.png', 'A (2).png', 'a (3).png', 'noext', 'noext (2)', 'x-y.png']);
});

test('writes every resource into the archive', async () => {
  const { fetch } = fakeUpstream([[/qpic/, () => new Response(PNG_BYTES, { headers: { 'content-type': 'image/png' } })]]);
  const fetcher = createFetcher({ fetch });
  const items = [
    { url: 'https://mmbiz.qpic.cn/a/0', name: '图.png' },
    { url: 'https://mmbiz.qpic.cn/b/0', name: '图.png' },
    { url: 'https://mmbiz.qpic.cn/c/0', name: '../../evil.png' }
  ];
  const progress = [];
  const { result, bytes } = archiveTo({ items, fetchResource: fetcher.fetchResource, onProgress: p => progress.push(p.current) });
  assert.deepEqual(await result, { added: 3, failed: [] });
  const files = readZip(await bytes);
  assert.deepEqual(Object.keys(files), ['图.png', '图 (2).png', '-..-evil.png']);
  assert.ok(files['图.png'].equals(PNG_BYTES));
  assert.deepEqual(progress, [1, 2, 3]);
});

test('skips unavailable resources and lists them in a manifest', async () => {
  const { fetch } = fakeUpstream([
    ['https://mmbiz.qpic.cn/ok/0', () => new Response('ok')],
    ['https://mmbiz.qpic.cn/missing/0', () => new Response('nope', { status: 404 })]
  ]);
  const items = [
    { url: 'https://mmbiz.qpic.cn/ok/0', name: 'ok.txt' },
    { url: 'https://mmbiz.qpic.cn/missing/0', name: 'missing.txt' },
    { url: 'http://127.0.0.1/', name: 'blocked.txt' }
  ];
  const { result, bytes } = archiveTo({ items, fetchResource: createFetcher({ fetch }).fetchResource });
  const { added, failed } = await result;
  assert.equal(added, 1);
  assert.deepEqual(failed.map(item => item.name), ['missing.txt', 'blocked.txt']);
  const files = readZip(await bytes);
  assert.equal(files['ok.txt'].toString(), 'ok');
  assert.match(files[FAILURE_MANIFEST_NAME].toString(), /missing\.txt\t资源服务器返回了 404/);
});

test('fetches resources one at a time so queued bodies cannot time out', async () => {
  let active = 0;
  let peak = 0;
  const fetchResource = async () => {
    active += 1;
    peak = Math.max(peak, active);
    const stream = PassThrough.from(['data']);
    stream.once('close', () => { active -= 1; });
    return { body: stream, contentLength: 4, contentType: 'text/plain' };
  };
  const items = Array.from({ length: 5 }, (_, i) => ({ url: `u${i}`, name: `${i}.txt` }));
  const { result, bytes } = archiveTo({ items, fetchResource });
  await result;
  await bytes;
  assert.equal(peak, 1);
});

test('enforces the total archive size budget', async () => {
  const { fetch } = fakeUpstream([[/qpic/, () => new Response(byteStream(600), { headers: { 'content-length': '600' } })]]);
  const items = [1, 2, 3].map(i => ({ url: `https://mmbiz.qpic.cn/${i}/0`, name: `${i}.bin` }));
  const { result, bytes } = archiveTo({ items, fetchResource: createFetcher({ fetch }).fetchResource, maxArchiveBytes: 1000 });
  const { added, failed } = await result;
  assert.equal(added, 1);
  assert.deepEqual(failed.map(item => item.reason), ['超过压缩包总大小限制', '超过压缩包总大小限制']);
  assert.ok(readZip(await bytes)['1.bin']);
});

test('fails the archive (instead of crashing) when a stream exceeds the limit mid-way', async () => {
  const { fetch } = fakeUpstream([[/qpic/, () => new Response(byteStream(5000))]]);
  const items = [{ url: 'https://mmbiz.qpic.cn/a/0', name: 'big.bin' }];
  const output = new PassThrough();
  output.resume();
  await assert.rejects(writeArchive({ items, output, fetchResource: createFetcher({ fetch }).fetchResource, maxResourceBytes: 1000 }),
    error => error.code === 'TOO_LARGE');
});

test('stops when the signal aborts', async () => {
  const controller = new AbortController();
  const fetchResource = async () => {
    controller.abort(new Error('client gone'));
    throw new Error('aborted');
  };
  const output = new PassThrough();
  output.resume();
  await assert.rejects(writeArchive({
    items: [{ url: 'a', name: 'a' }, { url: 'b', name: 'b' }], output, fetchResource, maxResourceBytes: 10, signal: controller.signal
  }), /client gone/);
});
