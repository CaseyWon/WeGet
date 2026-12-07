import { inflateRawSync } from 'node:zlib';
import { once } from 'node:events';
import { createApp } from '../lib/app.js';
import { loadConfig } from '../lib/config.js';

export const ARTICLE_URL = 'https://mp.weixin.qq.com/s/example';

/** 1×1 透明 PNG。 */
export const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

export function articleHtml({ title = '一篇测试文章', images = [], extra = '' } = {}) {
  const body = images.map(url => `<img data-src="${url}" alt="图">`).join('\n');
  return `<!doctype html><html><head>
    <meta property="og:title" content="${title}">
    <meta property="og:image" content="https://mmbiz.qpic.cn/cover/0?wx_fmt=jpeg">
    <meta name="author" content="测试公众号">
  </head><body><div id="js_content">${body}${extra}</div>
  <script>var ct = "1700000000";</script></body></html>`;
}

/** 生成一个按字节数产出数据的流，可选择不带 content-length。 */
export function byteStream(totalBytes, chunkSize = 64 * 1024) {
  let sent = 0;
  return new ReadableStream({
    pull(controller) {
      if (sent >= totalBytes) return controller.close();
      const size = Math.min(chunkSize, totalBytes - sent);
      sent += size;
      controller.enqueue(new Uint8Array(size).fill(7));
      return undefined;
    }
  });
}

/**
 * 假的上游 fetch：按 URL 匹配路由，记录每次调用。
 * 路由值可以是 Response 工厂函数 (url, init) => Response。
 */
export function fakeUpstream(routes) {
  const calls = [];
  const fetch = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (init.signal?.aborted) throw init.signal.reason;
    for (const [match, handler] of routes) {
      if (typeof match === 'string' ? url === match : match.test(url)) return handler(url, init);
    }
    return new Response('not found', { status: 404 });
  };
  return { fetch, calls };
}

export function testConfig(overrides = {}) {
  return { ...loadConfig({ NODE_ENV: 'test', SIGNING_SECRET: 'x'.repeat(40) }), ...overrides };
}

/** 在随机端口启动应用，返回 base URL 和关闭函数。 */
// 默认不真的打开资源管理器，需要断言时由测试传入 reveal。
const noReveal = async () => { throw new Error('reveal not expected in this test'); };

export async function startTestServer({ fetch, config = testConfig(), logger, reveal = noReveal } = {}) {
  const app = createApp({ config, fetch, logger, reveal });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    server,
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
    post: (path, body, headers = {}) => globalThis.fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body)
    })
  };
}

/** 读取 ZIP 中央目录，返回 { name: Buffer }。只支持 stored / deflate，够测试用。 */
export function readZip(buffer) {
  const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('不是有效的 ZIP 文件');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const files = {};
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('中央目录损坏');
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const data = buffer.subarray(start, start + compressedSize);
    files[name] = method === 8 ? inflateRawSync(data) : Buffer.from(data);
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

/** 收集日志行，便于断言。 */
export function memoryLogger() {
  const lines = [];
  const stream = { write: line => lines.push(JSON.parse(line)) };
  return { lines, stream };
}
