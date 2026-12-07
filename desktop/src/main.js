import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, protocol, session, shell } from 'electron';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { pipeline as pipeStreams, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeArchive } from './shared/archive.js';
import { ByteLimit, createFetcher } from './shared/fetcher.js';
import { isFileUrl, readLocalSource } from './shared/local.js';
import { extensionFromUrl, parseWeChatArticle } from './shared/parser.js';
import { anyHost, createSigner, safeUrl, sanitizeFilename } from './shared/security.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rendererRoot = path.join(__dirname, 'renderer');
const MAX_RESOURCE_BYTES = 50 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_ARCHIVE_ITEMS = 100;
const PREVIEW_TYPES = new Set(['head', 'card', 'image']);
// 桌面端令牌只在本进程内使用，有效期与应用生命周期一致即可。
const { sign, verify } = createSigner({ ttlMs: 7 * 24 * 60 * 60 * 1000 });
const fetcher = createFetcher({ limits: { maxResourceBytes: MAX_RESOURCE_BYTES, resourceTimeoutMs: 25_000 } });

protocol.registerSchemesAsPrivileged([
  { scheme: 'weget-app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'weget-resource', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }
]);

function assertTrustedSender(event) {
  if (!event.senderFrame?.url?.startsWith('weget-app://app/')) throw new Error('拒绝来自未知页面的请求');
}

function previewUrl(url) {
  return `weget-resource://asset/view?url=${encodeURIComponent(url)}&token=${encodeURIComponent(sign(url))}`;
}

function fileExtension(contentType = '', url = '') {
  const fromUrl = extensionFromUrl(url);
  if (fromUrl) return fromUrl;
  const types = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
    'video/mp4': 'mp4', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a',
    'application/pdf': 'pdf', 'application/zip': 'zip'
  };
  return types[contentType.split(';')[0].toLowerCase()] || 'bin';
}

function verifiedUrl(item) {
  const url = String(item?.url || '');
  if (!verify(url, String(item?.token || ''))) throw new Error('资源签名已失效，请重新解析');
  if (!fetcher.resourceAllowed(url)) throw new Error('不允许下载该资源');
  return url;
}

// 本机文件不受单个资源大小限制（限制只用来防止网络资源过大）。
function resourceLimit(resource) {
  return new ByteLimit(resource.local ? Infinity : MAX_RESOURCE_BYTES);
}

/** 文件在资源管理器中选中显示，文件夹直接打开。 */
async function showInFolder(target) {
  let info;
  try { info = await stat(target); } catch { throw new Error(`找不到路径：${target}`); }
  if (!info.isDirectory()) return shell.showItemInFolder(target);
  const failure = await shell.openPath(target);
  if (failure) throw new Error(failure);
  return undefined;
}

async function replaceWithTemp(tempPath, finalPath) {
  await rm(finalPath, { force: true });
  await rename(tempPath, finalPath);
}

async function createMainWindow() {
  const win = new BrowserWindow({
    width: 1380, height: 900, minWidth: 980, minHeight: 680,
    show: false, backgroundColor: '#f3f1e9',
    title: 'WeGet Desktop', titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#f3f1e9', symbolColor: '#171714', height: 48 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      webSecurity: true, devTools: !app.isPackaged
    }
  });

  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.once('ready-to-show', () => win.show());
  await win.loadURL('weget-app://app/index.html');
}

function registerProtocols() {
  protocol.handle('weget-app', request => {
    let requested;
    try {
      const url = new URL(request.url);
      requested = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    } catch {
      return new Response('Bad request', { status: 400 });
    }
    const candidate = path.resolve(rendererRoot, `.${requested}`);
    if (!candidate.startsWith(`${rendererRoot}${path.sep}`)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(candidate).toString());
  });

  protocol.handle('weget-resource', async request => {
    try {
      const requestUrl = new URL(request.url);
      const url = requestUrl.searchParams.get('url') || '';
      if (!verify(url, requestUrl.searchParams.get('token') || '')) return new Response('Forbidden', { status: 403 });
      // 预览用文章里的压缩图即可，原图只在保存时下载。
      const resource = await fetcher.fetchResource(url, { preferOriginal: false });
      const limited = pipeStreams(resource.body, resourceLimit(resource), () => {});
      return new Response(Readable.toWeb(limited), {
        status: 200,
        headers: {
          'content-type': resource.contentType,
          'cache-control': 'private, max-age=3600',
          'x-content-type-options': 'nosniff'
        }
      });
    } catch (error) {
      return new Response('Unavailable', { status: error?.status === 413 ? 413 : 502 });
    }
  });
}

function registerIpc() {
  ipcMain.handle('clipboard:read', event => { assertTrustedSender(event); return clipboard.readText(); });

  ipcMain.handle('article:parse', async (event, payload) => {
    assertTrustedSender(event);
    const input = String(payload?.url ?? '');
    const localPath = fetcher.localPathFor(input);
    let parsed;
    if (localPath) {
      parsed = await readLocalSource(localPath);
    } else {
      const { url, html } = await fetcher.fetchArticleHtml(input);
      parsed = parseWeChatArticle(html, url.toString());
    }
    const resources = parsed.resources.filter(item => fetcher.resourceAllowed(item.url)).map(item => ({
      ...item, token: sign(item.url),
      previewUrl: PREVIEW_TYPES.has(item.type) ? previewUrl(item.url) : ''
    }));
    const counts = Object.fromEntries(Object.keys(parsed.counts).map(type => [type, resources.filter(item => item.type === type).length]));
    return { ...parsed, resources, counts, total: resources.length };
  });

  ipcMain.handle('article:open-source', async (event, payload) => {
    assertTrustedSender(event);
    // 本地来源用资源管理器打开；网络链接只允许 http/https，用系统浏览器打开。
    if (isFileUrl(payload?.url)) {
      await showInFolder(fileURLToPath(String(payload.url)));
      return { ok: true };
    }
    const url = safeUrl(payload?.url, anyHost);
    await shell.openExternal(url.toString());
    return { ok: true };
  });

  ipcMain.handle('resource:reveal', async (event, item) => {
    assertTrustedSender(event);
    const url = verifiedUrl(item);
    if (!isFileUrl(url)) throw new Error('只能打开本地文件所在的文件夹');
    await showInFolder(fileURLToPath(url));
    return { ok: true };
  });

  ipcMain.handle('resource:save', async (event, item) => {
    assertTrustedSender(event);
    const url = verifiedUrl(item);
    const defaultName = sanitizeFilename(item?.name || 'resource');
    const chosen = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
      title: '保存资源', defaultPath: path.join(app.getPath('downloads'), defaultName),
      buttonLabel: '保存'
    });
    if (chosen.canceled || !chosen.filePath) return { canceled: true };
    const resource = await fetcher.fetchResource(url);
    let finalPath = chosen.filePath;
    if (!path.extname(finalPath)) finalPath += `.${fileExtension(resource.contentType, url)}`;
    await mkdir(path.dirname(finalPath), { recursive: true });
    const tempPath = `${finalPath}.part-${process.pid}`;
    try {
      await pipeline(resource.body, resourceLimit(resource), createWriteStream(tempPath));
      await replaceWithTemp(tempPath, finalPath);
    } catch (error) {
      await rm(tempPath, { force: true });
      throw error;
    }
    return { canceled: false, path: finalPath };
  });

  ipcMain.handle('resources:archive', async (event, payload) => {
    assertTrustedSender(event);
    const requested = Array.isArray(payload?.resources) ? payload.resources.slice(0, MAX_ARCHIVE_ITEMS) : [];
    if (!requested.length) throw new Error('请至少选择一个资源');
    const items = requested.flatMap(item => {
      try { return [{ url: verifiedUrl(item), name: String(item.name || '') }]; } catch { return []; }
    });
    if (!items.length) throw new Error('资源签名已失效，请重新解析');
    const articleTitle = sanitizeFilename(payload?.articleTitle || 'WeGet');
    const chosen = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
      title: '导出资源包', defaultPath: path.join(app.getPath('downloads'), `${articleTitle}-资源.zip`),
      buttonLabel: '导出 ZIP', filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }]
    });
    if (chosen.canceled || !chosen.filePath) return { canceled: true };
    const finalPath = chosen.filePath.toLowerCase().endsWith('.zip') ? chosen.filePath : `${chosen.filePath}.zip`;
    const tempPath = `${finalPath}.part-${process.pid}`;
    const controller = new AbortController();
    const onDestroyed = () => controller.abort(new Error('窗口已关闭'));
    event.sender.once('destroyed', onDestroyed);
    try {
      const result = await writeArchive({
        items,
        output: createWriteStream(tempPath),
        fetchResource: fetcher.fetchResource,
        maxResourceBytes: MAX_RESOURCE_BYTES,
        maxArchiveBytes: MAX_ARCHIVE_BYTES,
        signal: controller.signal,
        onProgress: progress => { if (!event.sender.isDestroyed()) event.sender.send('download:progress', progress); }
      });
      await replaceWithTemp(tempPath, finalPath);
      return { canceled: false, path: finalPath, added: result.added, failed: result.failed.length };
    } catch (error) {
      await rm(tempPath, { force: true });
      throw error;
    } finally {
      event.sender.removeListener('destroyed', onDestroyed);
    }
  });
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  registerProtocols(); registerIpc();
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  await createMainWindow();
  app.on('activate', async () => { if (BrowserWindow.getAllWindows().length === 0) await createMainWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
