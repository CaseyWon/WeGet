// 此文件由 scripts/sync-shared.mjs 从 lib/archive.js 生成，请修改源文件后运行 npm run sync:shared。
import { pipeline } from 'node:stream';
import { ZipArchive } from 'archiver';
import { ByteLimit } from './fetcher.js';
import { sanitizeFilename } from './security.js';

export const FAILURE_MANIFEST_NAME = '未能下载的资源.txt';

/** 同一个 ZIP 里不允许重名条目：重名时在扩展名前追加序号。 */
export function createNameAllocator() {
  const used = new Set();
  return raw => {
    const name = sanitizeFilename(raw);
    const dot = name.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
    let candidate = name;
    for (let index = 2; used.has(candidate.toLowerCase()); index += 1) candidate = `${stem} (${index})${ext}`;
    used.add(candidate.toLowerCase());
    return candidate;
  };
}

// 源流可能在 archiver 开始读取之前就出错（例如上游断开、超过大小限制），
// 那时 archiver 还没挂上 error 监听，永远等不到结果，所以这里也直接监听源流。
function waitForEntry(archive, source) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      archive.off('entry', onEntry);
      archive.off('error', onError);
      source.off('error', onError);
    };
    const onEntry = () => { cleanup(); resolve(); };
    const onError = error => { cleanup(); reject(error); };
    archive.once('entry', onEntry);
    archive.once('error', onError);
    source.once('error', onError);
  });
}

/**
 * 把资源逐个写入 ZIP 并输出到 output。
 *
 * - 逐项抓取：上一项写完再请求下一项，避免排队中的响应体因超时被中断；
 * - 单项不可用时跳过，并在 ZIP 里附一份失败清单；
 * - 总大小超过 maxArchiveBytes 后，后续资源记入失败清单；
 * - signal 中止（例如客户端断开）时停止抓取并放弃归档。
 *
 * @returns {Promise<{ added: number, failed: Array<{ name: string, reason: string }> }>}
 */
export async function writeArchive({
  items,
  output,
  fetchResource,
  maxResourceBytes,
  maxArchiveBytes = Infinity,
  signal,
  onProgress = () => {},
  compressionLevel = 6
}) {
  const archive = new ZipArchive({ zlib: { level: compressionLevel } });
  const allocate = createNameAllocator();
  const failed = [];
  let added = 0;
  let totalBytes = 0;
  let fatal;

  const done = new Promise((resolve, reject) => {
    // 等 close 而不是 finish：写文件时要等句柄真正关闭后才能重命名（Windows）。
    output.once('close', resolve);
    output.once('error', reject);
    archive.once('error', reject);
  });
  done.catch(() => {});
  // 常驻监听：archiver / 输出流可能多次报错，不能留下未处理的 error 事件让进程崩溃。
  archive.on('error', error => { fatal ??= error; });
  output.on('error', error => { fatal ??= error; });
  archive.on('warning', error => { fatal ??= error; });
  archive.pipe(output);

  const abort = error => {
    fatal ??= error;
    archive.abort();
  };
  const onSignal = () => abort(signal.reason ?? new Error('已取消'));
  signal?.addEventListener('abort', onSignal, { once: true });

  try {
    for (let index = 0; index < items.length; index += 1) {
      if (signal?.aborted || fatal) break;
      const item = items[index];
      const name = allocate(item.name || `resource-${index + 1}`);
      onProgress({ current: index + 1, total: items.length, name });

      const remaining = maxArchiveBytes - totalBytes;
      if (remaining <= 0) {
        failed.push({ name, reason: '超过压缩包总大小限制' });
        continue;
      }

      let resource;
      try {
        resource = await fetchResource(item.url, { signal });
      } catch (error) {
        if (signal?.aborted) break;
        failed.push({ name, reason: error.message || '下载失败' });
        continue;
      }
      if (resource.contentLength && resource.contentLength > remaining) {
        resource.body.destroy();
        failed.push({ name, reason: '超过压缩包总大小限制' });
        continue;
      }

      const limiter = new ByteLimit(Math.min(resource.local ? Infinity : maxResourceBytes, remaining));
      // pipeline 负责把上游网络错误、超限错误统一传递并销毁两端，不会出现未处理的 error 事件。
      const source = pipeline(resource.body, limiter, () => {});
      const entryDone = waitForEntry(archive, source);
      archive.append(source, { name });
      await entryDone;
      totalBytes += limiter.total;
      added += 1;
    }

    if (fatal || signal?.aborted) throw fatal ?? signal.reason;
    if (failed.length) {
      const lines = failed.map(({ name, reason }) => `${name}\t${reason}`);
      archive.append(`以下资源未能写入压缩包：\r\n\r\n${lines.join('\r\n')}\r\n`, { name: allocate(FAILURE_MANIFEST_NAME) });
    }
    await archive.finalize();
    await done;
    return { added, failed };
  } catch (error) {
    archive.abort();
    throw error;
  } finally {
    signal?.removeEventListener('abort', onSignal);
  }
}
