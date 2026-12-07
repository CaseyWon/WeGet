import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { writeArchive } from './archive.js';
import { loadConfig } from './config.js';
import { ByteLimit, createFetcher, UpstreamError } from './fetcher.js';
import { isFileUrl, readLocalSource, revealLocalPath } from './local.js';
import { createLogger } from './logger.js';
import { extensionFromUrl, parseWeChatArticle } from './parser.js';
import { contentDisposition, createSigner, isInlineSafeType, sanitizeFilename } from './security.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const { version: VERSION } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const PREVIEW_TYPES = new Set(['head', 'card', 'image']);
const CONTENT_TYPE_EXTENSIONS = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
  'image/svg+xml': 'svg', 'video/mp4': 'mp4', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a',
  'application/pdf': 'pdf', 'application/zip': 'zip'
};

const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

export function fileExtension(contentType = '', url = '') {
  return extensionFromUrl(url) || CONTENT_TYPE_EXTENSIONS[String(contentType).split(';')[0].trim().toLowerCase()] || 'bin';
}

function securityHeaders(_req, res, next) {
  res.setHeader('Content-Security-Policy', PAGE_CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  next();
}

/** 进程内固定窗口限流。多实例部署时应改为网关或 Redis 限流。 */
export function createRateLimiter({ windowMs, max, now = Date.now }) {
  const hits = new Map();
  let lastSweep = now();
  return (req, res, next) => {
    if (!max) return next();
    const current = now();
    if (current - lastSweep > windowMs) {
      for (const [key, entry] of hits) if (entry.resetAt <= current) hits.delete(key);
      lastSweep = current;
    }
    const key = req.ip || 'unknown';
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= current) {
      entry = { count: 0, resetAt: current + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    const remaining = Math.max(0, max - entry.count);
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(remaining));
    res.setHeader('RateLimit-Reset', String(Math.ceil((entry.resetAt - current) / 1000)));
    if (entry.count > max) {
      res.setHeader('Retry-After', String(Math.ceil((entry.resetAt - current) / 1000)));
      return res.status(429).json({ error: '请求过于频繁，请稍后再试', code: 'RATE_LIMITED' });
    }
    return next();
  };
}

function sendError(res, status, message, code, requestId) {
  res.status(status).json({ error: message, code, requestId });
}

/**
 * 创建 Express 应用。依赖（配置、fetch、日志）全部可注入，测试时无需访问真实网络。
 */
export function createApp({
  config = loadConfig(), fetch: fetchImpl = globalThis.fetch, lookup, logger, reveal = revealLocalPath
} = {}) {
  const log = logger ?? createLogger({ level: config.logLevel });
  const { sign, verify } = createSigner({ secret: config.signingSecret, ttlMs: config.tokenTtlMs });
  const fetcher = createFetcher({ fetch: fetchImpl, lookup, limits: config });
  const rateLimit = createRateLimiter({ windowMs: config.rateLimitWindowMs, max: config.rateLimitMax });
  const startedAt = Date.now();
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.set('json escape', true);

  app.use((req, res, next) => {
    const incoming = req.get('x-request-id');
    req.id = incoming && /^[\w.-]{1,64}$/.test(incoming) ? incoming : crypto.randomUUID();
    req.log = log.child({ requestId: req.id });
    res.setHeader('X-Request-Id', req.id);
    const started = process.hrtime.bigint();
    res.on('close', () => {
      if (!req.path.startsWith('/api/')) return;
      const durationMs = Number(process.hrtime.bigint() - started) / 1e6;
      req.log.info('request', {
        method: req.method, path: req.path, status: res.statusCode,
        durationMs: Math.round(durationMs), aborted: !res.writableFinished
      });
    });
    next();
  });
  app.use(securityHeaders);
  app.use(express.static(PUBLIC_DIR, { index: 'index.html', maxAge: config.nodeEnv === 'production' ? '1h' : 0 }));
  app.use('/api', express.json({ limit: '1mb' }));

  const toResource = item => {
    const token = sign(item.url);
    const query = new URLSearchParams({ url: item.url, token, filename: item.name });
    return {
      ...item,
      token,
      previewUrl: PREVIEW_TYPES.has(item.type) ? `/api/resource?${query}&inline=1` : '',
      downloadUrl: `/api/resource?${query}`
    };
  };

  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, status: 'ok', version: VERSION, uptimeSeconds: Math.round((Date.now() - startedAt) / 1000) });
  });

  app.post('/api/parse', rateLimit, async (req, res, next) => {
    try {
      const input = String(req.body?.url ?? '');
      const localPath = fetcher.localPathFor(input);
      let parsed;
      if (localPath) {
        parsed = await readLocalSource(localPath);
      } else {
        const { url, html } = await fetcher.fetchArticleHtml(input);
        parsed = parseWeChatArticle(html, url.toString());
      }
      const resources = parsed.resources.filter(item => fetcher.resourceAllowed(item.url)).map(toResource);
      const counts = Object.fromEntries(Object.keys(parsed.counts).map(type => [type, resources.filter(item => item.type === type).length]));
      // 本地来源附带签名，前端可以请求打开它所在的文件夹。
      const article = isFileUrl(parsed.article.sourceUrl)
        ? { ...parsed.article, revealToken: sign(parsed.article.sourceUrl) }
        : parsed.article;
      req.log.info(localPath ? 'local source read' : 'article parsed', {
        host: localPath ? 'local' : new URL(parsed.article.sourceUrl).hostname, total: resources.length
      });
      res.setHeader('Cache-Control', 'no-store');
      res.json({ ...parsed, article, resources, counts, total: resources.length });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/resource', async (req, res, next) => {
    const url = String(req.query.url ?? '');
    if (!verify(url, String(req.query.token ?? ''))) {
      return sendError(res, 403, '下载签名已失效，请重新解析', 'INVALID_TOKEN', req.id);
    }
    const controller = new AbortController();
    res.once('close', () => { if (!res.writableFinished) controller.abort(new Error('客户端已断开')); });
    const inline = req.query.inline === '1';
    let resource;
    try {
      // 网络地址在 fetchResource 内校验协议与域名；file:// 地址按 allowLocalFiles 放行。
      // 列表预览用文章里的压缩图即可；下载时才换成原图。
      resource = await fetcher.fetchResource(url, { signal: controller.signal, preferOriginal: !inline });
    } catch (error) {
      return next(error);
    }
    const wantsInline = inline && isInlineSafeType(resource.contentType);
    let filename = sanitizeFilename(String(req.query.filename ?? 'resource'));
    if (!path.extname(filename)) filename += `.${fileExtension(resource.contentType, url)}`;
    res.setHeader('Content-Type', resource.contentType);
    res.setHeader('Content-Disposition', contentDisposition(filename, wantsInline));
    // 代理来的内容一律放进沙箱：即使上游返回 HTML，也无法在本站源下执行脚本。
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=3600');
    if (resource.contentLength) res.setHeader('Content-Length', String(resource.contentLength));
    // 本机文件不受单个资源大小限制（限制只用来防止网络资源过大）。
    pipeline(resource.body, new ByteLimit(resource.local ? Infinity : config.maxResourceBytes), res, error => {
      if (error && !controller.signal.aborted) req.log.warn('resource stream failed', { err: error });
    });
    return undefined;
  });

  // 在运行本服务的电脑上打开本地资源所在的文件夹（文件会被选中）。
  app.post('/api/reveal', async (req, res, next) => {
    const url = String(req.body?.url ?? '');
    if (!verify(url, String(req.body?.token ?? ''))) {
      return sendError(res, 403, '签名已失效，请重新解析', 'INVALID_TOKEN', req.id);
    }
    if (!isFileUrl(url)) return sendError(res, 400, '只能打开本地文件所在的文件夹', 'NOT_LOCAL', req.id);
    if (!config.allowLocalFiles) return sendError(res, 403, '未开启本地文件读取', 'LOCAL_DISABLED', req.id);
    try {
      await reveal(url);
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ ok: true });
    } catch (error) {
      return next(error);
    }
  });

  app.post('/api/download', rateLimit, async (req, res, next) => {
    const requested = Array.isArray(req.body?.resources) ? req.body.resources : [];
    if (!requested.length) return sendError(res, 400, '请至少选择一个资源', 'EMPTY_SELECTION', req.id);
    if (requested.length > config.maxArchiveItems) {
      return sendError(res, 400, `单次最多打包 ${config.maxArchiveItems} 项资源`, 'TOO_MANY_ITEMS', req.id);
    }
    const items = requested.filter(item => item && typeof item.url === 'string' && verify(item.url, item.token));
    if (!items.length) return sendError(res, 403, '资源签名已失效，请重新解析', 'INVALID_TOKEN', req.id);
    const invalid = requested.length - items.length;

    const controller = new AbortController();
    res.once('close', () => { if (!res.writableFinished) controller.abort(new Error('客户端已断开')); });
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', contentDisposition('WeGet-资源.zip'));
    res.setHeader('Cache-Control', 'no-store');
    try {
      const result = await writeArchive({
        items: items.map(item => ({ url: item.url, name: String(item.name ?? '') })),
        output: res,
        fetchResource: fetcher.fetchResource,
        maxResourceBytes: config.maxResourceBytes,
        maxArchiveBytes: config.maxArchiveBytes,
        signal: controller.signal
      });
      req.log.info('archive sent', { added: result.added, failed: result.failed.length, invalid });
    } catch (error) {
      if (controller.signal.aborted) return undefined;
      if (!res.headersSent) return next(error);
      req.log.warn('archive stream failed', { err: error });
      res.destroy(error);
    }
    return undefined;
  });

  app.use('/api', (req, res) => sendError(res, 404, '接口不存在', 'NOT_FOUND', req.id));

  app.use((req, res) => {
    if (req.method === 'GET' || req.method === 'HEAD') return res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
    return sendError(res, 404, '接口不存在', 'NOT_FOUND', req.id);
  });

  // 统一错误出口：对外只暴露可展示的消息，内部细节写日志。
  app.use((error, req, res, _next) => {
    if (res.headersSent) return res.destroy(error);
    if (error.type === 'entity.parse.failed') return sendError(res, 400, '请求体不是有效的 JSON', 'INVALID_JSON', req.id);
    if (error.type === 'entity.too.large') return sendError(res, 413, '请求体过大', 'PAYLOAD_TOO_LARGE', req.id);
    const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600 ? error.status : 500;
    const expose = error.expose === true || error instanceof UpstreamError;
    if (!expose) {
      req.log.error('unhandled error', { err: error, status, path: req.path });
    } else {
      // 预期内的错误（参数错误、上游失败）不打印堆栈，只记录原因，必要时附上底层 cause。
      const cause = error.cause ? { name: error.cause.name, message: error.cause.message } : undefined;
      req.log[status >= 500 ? 'warn' : 'info']('request failed', { status, code: error.code, reason: error.message, cause, path: req.path });
    }
    return sendError(res, status === 499 ? 400 : status, expose ? error.message : '服务器内部错误，请稍后重试', error.code || 'INTERNAL_ERROR', req.id);
  });

  return app;
}
