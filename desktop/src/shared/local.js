// 此文件由 scripts/sync-shared.mjs 从 lib/local.js 生成，请修改源文件后运行 npm run sync:shared。
import { spawn as spawnProcess } from 'node:child_process';
import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseWeChatArticle, TYPE_LABELS } from './parser.js';

/**
 * 本地文件夹 / 文件读取：输入本机路径（如 D:\照片、"C:\a b\c"、file:///D:/x、~/Pictures）时，
 * 列出其中的文件，或解析本地 HTML 页面，资源地址统一用 file:// URL 表示。
 */

const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'avif', 'heic', 'heif', 'ico', 'tif', 'tiff']);
const VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'wmv', 'flv', '3gp', 'mpg', 'mpeg', 'ts', 'm3u8']);
const AUDIO_EXTENSIONS = new Set(['mp3', 'm4a', 'wav', 'flac', 'aac', 'ogg', 'oga', 'opus', 'wma', 'amr']);
const LOCAL_LABELS = { ...TYPE_LABELS, image: '图片' };
const HTML_EXTENSIONS = new Set(['html', 'htm', 'xhtml']);
const MIME_TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  svg: 'image/svg+xml', avif: 'image/avif', heic: 'image/heic', heif: 'image/heif', ico: 'image/x-icon',
  tif: 'image/tiff', tiff: 'image/tiff',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska',
  avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv', flv: 'video/x-flv', '3gp': 'video/3gpp', mpg: 'video/mpeg',
  mpeg: 'video/mpeg', ts: 'video/mp2t', m3u8: 'application/vnd.apple.mpegurl',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', flac: 'audio/flac', aac: 'audio/aac', ogg: 'audio/ogg',
  oga: 'audio/ogg', opus: 'audio/opus', wma: 'audio/x-ms-wma', amr: 'audio/amr',
  pdf: 'application/pdf', zip: 'application/zip', txt: 'text/plain; charset=utf-8', csv: 'text/csv; charset=utf-8',
  json: 'application/json', html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8'
};

export const LOCAL_DEFAULTS = Object.freeze({
  maxFiles: 2000,
  maxDepth: 8,
  maxHtmlBytes: 8 * 1024 * 1024
});

function localError(message, status = 400, code = 'LOCAL_ERROR', cause) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.status = status;
  error.code = code;
  error.expose = true;
  return error;
}

function extensionOf(file) {
  return path.extname(file).slice(1).toLowerCase();
}

export function localTypeOf(file) {
  const extension = extensionOf(file);
  if (IMAGE_EXTENSIONS.has(extension)) return 'image';
  if (VIDEO_EXTENSIONS.has(extension)) return 'video';
  if (AUDIO_EXTENSIONS.has(extension)) return 'audio';
  return 'file';
}

export function localContentType(file) {
  return MIME_TYPES[extensionOf(file)] || 'application/octet-stream';
}

export function isFileUrl(value) {
  return /^file:/i.test(String(value ?? '').trim());
}

/**
 * 输入是本机路径时返回绝对路径，否则返回空字符串（按网页链接处理）。
 * 兼容资源管理器“复制文件地址”带的引号。
 */
export function localPathFromInput(raw) {
  const value = String(raw ?? '').trim().replace(/^["']|["']$/g, '').trim();
  if (!value) return '';
  if (isFileUrl(value)) {
    try { return fileURLToPath(value); } catch (error) { throw localError('本地文件地址格式不正确', 400, 'INVALID_PATH', error); }
  }
  if (/^[a-z]:([\\/]|$)/i.test(value)) return path.resolve(/^[a-z]:$/i.test(value) ? `${value}\\` : value);
  if (/^\\\\[^\\/]+[\\/][^\\/]+/.test(value)) return path.resolve(value);
  if (value === '~' || /^~[\\/]/.test(value)) return path.join(os.homedir(), value.slice(1));
  if (value.startsWith('/') && !value.startsWith('//')) return path.resolve(value);
  return '';
}

function resourceId(url, type) {
  return crypto.createHash('sha256').update(`${type}:${url}`).digest('hex').slice(0, 16);
}

function countTypes(resources) {
  const counts = Object.fromEntries(Object.keys(TYPE_LABELS).map(type => [type, 0]));
  resources.forEach(item => { counts[item.type] += 1; });
  return counts;
}

function fileResource(absolute, root, size) {
  const url = pathToFileURL(absolute).toString();
  const type = localTypeOf(absolute);
  const relative = path.relative(root, absolute) || path.basename(absolute);
  const folder = path.dirname(relative);
  return {
    id: resourceId(url, type),
    type,
    typeLabel: LOCAL_LABELS[type],
    url,
    name: relative.split(path.sep).join('/'),
    alt: path.basename(absolute),
    width: null,
    height: null,
    size,
    source: folder === '.' ? '本地文件' : `本地 · ${folder.split(path.sep).join('/')}`
  };
}

/** 广度优先遍历：先列出顶层文件，再进入子文件夹；跳过隐藏项和无权限的目录。 */
async function walkFolder(root, { maxFiles, maxDepth }) {
  const resources = [];
  let truncated = false;
  let skipped = 0;
  let queue = [root];
  for (let depth = 0; queue.length && depth <= maxDepth; depth += 1) {
    const next = [];
    for (const dir of queue) {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch (error) {
        if (dir === root) throw error;
        skipped += 1;
        continue;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
      for (const entry of entries) {
        if (entry.name.startsWith('.') || entry.name.startsWith('$') || entry.name === 'System Volume Information') continue;
        const absolute = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          next.push(absolute);
        } else if (entry.isFile()) {
          if (resources.length >= maxFiles) { truncated = true; break; }
          let size;
          try { ({ size } = await stat(absolute)); } catch { skipped += 1; continue; }
          resources.push(fileResource(absolute, root, size));
        }
      }
      if (truncated) break;
    }
    if (truncated) break;
    queue = next;
    if (queue.length && depth === maxDepth) truncated = true;
  }
  return { resources, truncated, skipped };
}

async function readHead(file, limit) {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    if (size > limit) throw localError('本地网页文件过大', 413, 'TOO_LARGE');
    const buffer = Buffer.alloc(size);
    await handle.read(buffer, 0, size, 0);
    return buffer.toString('utf8');
  } finally {
    await handle.close();
  }
}

function toStatError(error, target) {
  if (error?.expose) return error;
  if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return localError(`找不到路径：${target}`, 404, 'NOT_FOUND', error);
  if (error?.code === 'EACCES' || error?.code === 'EPERM') return localError(`没有权限读取：${target}`, 403, 'NO_PERMISSION', error);
  return localError(`读取本地路径失败：${target}`, 500, 'LOCAL_READ_FAILED', error);
}

/**
 * 读取本地文件夹或文件，返回与文章解析相同结构的结果：
 * - 文件夹：列出其中所有文件（含子文件夹），按图片 / 视频 / 音频 / 其他分类；
 * - HTML 文件：按文章解析，页面里引用的本地图片、视频也能识别；
 * - 其他文件：作为单个资源返回。
 */
export async function readLocalSource(target, options = {}) {
  const settings = { ...LOCAL_DEFAULTS, ...options };
  let info;
  try { info = await stat(target); } catch (error) { throw toStatError(error, target); }
  const sourceUrl = pathToFileURL(target).toString();
  const title = path.basename(target) || target;

  if (info.isFile() && HTML_EXTENSIONS.has(extensionOf(target))) {
    let html;
    try { html = await readHead(target, settings.maxHtmlBytes); } catch (error) { throw toStatError(error, target); }
    const parsed = parseWeChatArticle(html, sourceUrl);
    return {
      ...parsed,
      article: {
        ...parsed.article,
        title: parsed.article.title === '未命名页面' ? title : parsed.article.title,
        author: parsed.article.author || '本地网页',
        local: true,
        localPath: target
      }
    };
  }

  let resources;
  let truncated = false;
  let skipped = 0;
  if (info.isDirectory()) {
    try { ({ resources, truncated, skipped } = await walkFolder(target, settings)); } catch (error) { throw toStatError(error, target); }
  } else {
    resources = [fileResource(target, path.dirname(target), info.size)];
  }
  const counts = countTypes(resources);
  const notes = [];
  if (truncated) notes.push(`文件较多，只列出了前 ${resources.length} 个`);
  if (skipped) notes.push(`${skipped} 项无权限读取已跳过`);
  return {
    article: {
      title,
      author: info.isDirectory() ? '本地文件夹' : '本地文件',
      description: [target, ...notes].join(' · '),
      publishedAt: info.mtime ? info.mtime.toISOString() : '',
      sourceUrl,
      local: true,
      localPath: target,
      truncated
    },
    resources,
    counts,
    total: resources.length
  };
}

/**
 * 在系统文件管理器中显示：文件会被选中，文件夹直接打开。
 * Windows 的 explorer 需要原样传参（/select,"路径"），否则带空格的路径会被拆开。
 */
export function revealCommand(target, isDirectory, platform = process.platform) {
  if (platform === 'win32') {
    return isDirectory
      ? { command: 'explorer.exe', args: [target], verbatim: false }
      : { command: 'explorer.exe', args: [`/select,"${target}"`], verbatim: true };
  }
  if (platform === 'darwin') return { command: 'open', args: isDirectory ? [target] : ['-R', target], verbatim: false };
  return { command: 'xdg-open', args: [isDirectory ? target : path.dirname(target)], verbatim: false };
}

/** 在运行本服务的电脑上打开 file:// 地址所在的文件夹。spawn、platform 可注入，便于测试。 */
export async function revealLocalPath(fileUrl, { spawn = spawnProcess, platform = process.platform } = {}) {
  let target;
  try { target = fileURLToPath(String(fileUrl)); } catch (error) { throw localError('本地文件地址格式不正确', 400, 'INVALID_PATH', error); }
  let info;
  try { info = await stat(target); } catch (error) { throw toStatError(error, target); }
  const { command, args, verbatim } = revealCommand(target, info.isDirectory(), platform);
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsVerbatimArguments: verbatim });
    child.once('error', error => reject(localError('无法打开文件夹', 500, 'REVEAL_FAILED', error)));
    child.once('spawn', () => { child.unref(); resolve(); });
  });
  return { path: target, isDirectory: info.isDirectory() };
}

/** 以流的形式打开本地文件，返回值与网络资源一致（url / contentType / contentLength / body）。 */
export async function openLocalFile(fileUrl, { signal } = {}) {
  let file;
  try { file = fileURLToPath(fileUrl); } catch (error) { throw localError('本地文件地址格式不正确', 400, 'INVALID_PATH', error); }
  let info;
  try { info = await stat(file); } catch (error) { throw toStatError(error, file); }
  if (!info.isFile()) throw localError('只能下载文件，不能下载文件夹', 400, 'NOT_A_FILE');
  if (signal?.aborted) throw signal.reason ?? new Error('已取消');
  const body = createReadStream(file);
  const onAbort = () => body.destroy(signal.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  body.once('close', () => signal?.removeEventListener('abort', onAbort));
  return {
    url: String(fileUrl),
    status: 200,
    contentType: localContentType(file),
    contentLength: info.size,
    body,
    local: true,
    abort: reason => body.destroy(reason)
  };
}
