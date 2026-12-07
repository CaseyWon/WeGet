// 此文件由 scripts/sync-shared.mjs 从 lib/fetcher.js 生成，请修改源文件后运行 npm run sync:shared。
import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Readable, Transform } from 'node:stream';
import { isFileUrl, localPathFromInput, openLocalFile } from './local.js';
import { anyHost, isArticleHost, isPrivateAddress, isResourceHost, safeUrl } from './security.js';

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
const ARTICLE_HEADERS = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36 MicroMessenger/8.0',
  'accept-language': 'zh-CN,zh;q=0.9',
  accept: 'text/html,application/xhtml+xml'
};
const RESOURCE_HEADERS = {
  referer: 'https://mp.weixin.qq.com/',
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36'
};
const BLOCKED_PAGE = /环境异常|访问过于频繁|请在微信客户端打开/i;

export const DEFAULT_LIMITS = Object.freeze({
  maxArticleBytes: 8 * 1024 * 1024,
  maxResourceBytes: 50 * 1024 * 1024,
  articleTimeoutMs: 45_000,
  resourceTimeoutMs: 20_000,
  resourceBodyTimeoutMs: 10 * 60_000,
  // 默认不限制域名，任何 http/https 链接（包括 c1n 等短链）都可以解析和下载。
  // 设为 true 时只允许微信文章与腾讯资源域名。
  strictHosts: false,
  // 默认允许访问本机与内网地址。设为 false 时会拦截 127.0.0.1、192.168.x.x 等地址。
  allowPrivateNetwork: true,
  // 默认允许读取本机文件夹和文件（输入 D:照片、file:///... 等本地路径）。设为 false 时关闭。
  allowLocalFiles: true
});

/** 面向调用方的错误：status 为对外 HTTP 状态码，message 可直接展示给用户。 */
export class UpstreamError extends Error {
  constructor(message, { status = 502, code = 'UPSTREAM_ERROR', cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'UpstreamError';
    this.status = status;
    this.code = code;
    this.expose = true;
  }
}

function formatBytes(bytes) {
  return `${Math.round(bytes / 1024 / 1024)} MB`;
}

/** 超过字节上限时以错误结束流。 */
export class ByteLimit extends Transform {
  constructor(limit, message = `资源文件超过 ${formatBytes(limit)} 限制`) {
    super();
    this.limit = limit;
    this.total = 0;
    this.message = message;
  }

  _transform(chunk, _encoding, callback) {
    this.total += chunk.length;
    if (this.total > this.limit) callback(new UpstreamError(this.message, { status: 413, code: 'TOO_LARGE' }));
    else callback(null, chunk);
  }
}

/**
 * 手动跟随重定向：每一跳都重新校验域名，并在发请求前调用 beforeRequest（用于拦截内网地址），
 * 防止被引导到不允许的地址（SSRF）。返回的 response.finalUrl 为最后一跳的地址。
 */
export async function fetchWithValidatedRedirects(fetchImpl, rawUrl, hostValidator, options = {}, beforeRequest) {
  let current = safeUrl(rawUrl, hostValidator);
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    if (beforeRequest) await beforeRequest(current);
    const response = await fetchImpl(current, { ...options, redirect: 'manual' });
    if (!REDIRECT_STATUS.has(response.status)) {
      Object.defineProperty(response, 'finalUrl', { value: current, configurable: true });
      return response;
    }
    const location = response.headers.get('location');
    if (!location) return response;
    await response.body?.cancel().catch(() => {});
    try {
      current = safeUrl(new URL(location, current).toString(), hostValidator);
    } catch (error) {
      throw new UpstreamError(`上游重定向到了不允许的地址：${error.message}`, { code: 'REDIRECT_BLOCKED' });
    }
  }
  throw new UpstreamError('重定向次数过多', { code: 'TOO_MANY_REDIRECTS' });
}

/** 边读边计数，超过上限立即中断，避免缺少 content-length 时把超大页面整页读进内存。 */
export async function readTextWithLimit(response, limit, message = '页面过大') {
  const declared = Number(response.headers.get('content-length'));
  if (declared > limit) {
    await response.body?.cancel().catch(() => {});
    throw new UpstreamError(message, { status: 502, code: 'TOO_LARGE' });
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let total = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      throw new UpstreamError(message, { status: 502, code: 'TOO_LARGE' });
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * 微信文章 HTML 里的图片给的是压缩地址：路径末段是压缩标记（如 /640）。
 * 把它改成 /0 就能拿到原图；只对腾讯图床生效，拿不到原图时回退到文章里给出的地址。
 */
export function originalImageUrl(value) {
  try {
    const parsed = new URL(value);
    if (!/(^|\.)qpic\.cn$/i.test(parsed.hostname)) return '';
    const segments = parsed.pathname.split('/');
    const last = segments[segments.length - 1];
    if (!/^\d+$/.test(last) || last === '0') return '';
    segments[segments.length - 1] = '0';
    parsed.pathname = segments.join('/');
    return parsed.toString();
  } catch {
    return '';
  }
}

export function isTimeoutError(error) {
  return error?.name === 'TimeoutError' || error?.cause?.name === 'TimeoutError';
}

function toUpstreamError(error, fallback) {
  if (error instanceof UpstreamError || error?.status) return error;
  if (isTimeoutError(error)) return new UpstreamError(`${fallback}超时，请稍后重试`, { status: 504, code: 'TIMEOUT', cause: error });
  if (error?.name === 'AbortError') return new UpstreamError(`${fallback}已取消`, { status: 499, code: 'ABORTED', cause: error });
  return new UpstreamError(`${fallback}失败，请检查网络后重试`, { code: 'NETWORK_ERROR', cause: error });
}

/**
 * 创建抓取器。fetchImpl、lookup（DNS 解析）可注入，便于测试和在 Electron 中复用。
 * 所有外部请求都经过域名策略、内网地址拦截、重定向校验、超时和大小限制。
 */
export function createFetcher({ fetch: fetchImpl = globalThis.fetch, lookup = dnsLookup, limits = {} } = {}) {
  const config = { ...DEFAULT_LIMITS, ...limits };
  const articleHostAllowed = config.strictHosts ? isArticleHost : anyHost;
  const resourceHostAllowed = config.strictHosts ? isResourceHost : anyHost;

  /** 发请求前解析域名，拒绝指向本机或内网的地址（包括 localhost 这类域名）。 */
  async function assertPublicAddress(url) {
    if (config.allowPrivateNetwork) return;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    let addresses;
    if (isIP(host)) {
      addresses = [host];
    } else {
      try {
        addresses = (await lookup(host, { all: true, verbatim: true })).map(entry => entry.address);
      } catch (error) {
        throw new UpstreamError(`无法解析域名 ${host}`, { code: 'DNS_FAILED', cause: error });
      }
    }
    if (!addresses.length || addresses.some(isPrivateAddress)) {
      throw new UpstreamError('不允许访问本机或内网地址', { status: 400, code: 'PRIVATE_ADDRESS' });
    }
  }

  function assertLocalAllowed() {
    if (!config.allowLocalFiles) throw new UpstreamError('未开启本地文件读取', { status: 403, code: 'LOCAL_DISABLED' });
  }

  /** 输入是本机路径时返回绝对路径（未开启本地读取时报错），否则返回空字符串。 */
  function localPathFor(input) {
    const localPath = localPathFromInput(input);
    if (localPath) assertLocalAllowed();
    return localPath;
  }

  /** 资源地址是否允许下载：本地文件看 allowLocalFiles，网络资源看域名策略。 */
  function resourceAllowed(rawUrl) {
    if (isFileUrl(rawUrl)) return Boolean(config.allowLocalFiles);
    try { return resourceHostAllowed(new URL(rawUrl).hostname); } catch { return false; }
  }

  async function fetchArticleOnce(articleUrl) {
    const response = await fetchWithValidatedRedirects(fetchImpl, articleUrl, articleHostAllowed, {
      headers: ARTICLE_HEADERS,
      signal: AbortSignal.timeout(config.articleTimeoutMs)
    }, assertPublicAddress);
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new UpstreamError(`页面返回了 ${response.status}`, { code: 'UPSTREAM_STATUS' });
    }
    return { url: response.finalUrl ?? articleUrl, html: await readTextWithLimit(response, config.maxArticleBytes) };
  }

  /**
   * 抓取文章 HTML。首次冷启动（DNS + TLS + 整页下载）可能较慢，超时会自动重试一次。
   * 短链（如 c1n.cn）会跟随跳转展开，返回的 url 是展开后的最终文章地址。
   */
  async function fetchArticleHtml(rawUrl) {
    const articleUrl = safeUrl(rawUrl, articleHostAllowed);
    let result;
    try {
      result = await fetchArticleOnce(articleUrl);
    } catch (error) {
      if (!isTimeoutError(error)) throw toUpstreamError(error, '请求页面');
      try { result = await fetchArticleOnce(articleUrl); } catch (retryError) { throw toUpstreamError(retryError, '请求页面'); }
    }
    if (BLOCKED_PAGE.test(result.html) && !/js_content/i.test(result.html)) {
      throw new UpstreamError('微信暂时拦截了本次访问，请稍后重试或更换网络', { status: 503, code: 'WECHAT_BLOCKED' });
    }
    return result;
  }

  async function requestResource(url, { signal } = {}) {
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal.reason);
    if (signal?.aborted) onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    // 只对“拿到响应头”限时；正文按更宽松的总时长限制，避免大视频在慢网络下被误杀。
    const headerTimer = setTimeout(() => controller.abort(new DOMException('资源响应超时', 'TimeoutError')), config.resourceTimeoutMs);
    let bodyTimer;
    const cleanup = () => {
      clearTimeout(headerTimer);
      clearTimeout(bodyTimer);
      signal?.removeEventListener('abort', onAbort);
    };
    try {
      const response = await fetchWithValidatedRedirects(fetchImpl, url, resourceHostAllowed, {
        headers: RESOURCE_HEADERS,
        signal: controller.signal
      }, assertPublicAddress);
      clearTimeout(headerTimer);
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => {});
        throw new UpstreamError(`资源服务器返回了 ${response.status}`, { code: 'UPSTREAM_STATUS' });
      }
      const length = Number(response.headers.get('content-length')) || 0;
      if (length > config.maxResourceBytes) {
        await response.body.cancel().catch(() => {});
        throw new UpstreamError(`资源文件超过 ${formatBytes(config.maxResourceBytes)} 限制`, { status: 413, code: 'TOO_LARGE' });
      }
      bodyTimer = setTimeout(() => controller.abort(new DOMException('资源下载超时', 'TimeoutError')), config.resourceBodyTimeoutMs);
      bodyTimer.unref?.();
      const body = Readable.fromWeb(response.body);
      body.once('close', cleanup);
      return {
        url: response.url || String(url),
        status: response.status,
        contentType: response.headers.get('content-type') || 'application/octet-stream',
        contentLength: length,
        body,
        abort: reason => controller.abort(reason)
      };
    } catch (error) {
      cleanup();
      throw toUpstreamError(error, '下载资源');
    }
  }

  /**
   * 下载资源，返回 Node.js 可读流。默认优先尝试原图地址，失败时回退到文章给出的地址；
   * 预览场景可传 preferOriginal: false 直接使用压缩图，加快加载。
   */
  async function fetchResource(rawUrl, options = {}) {
    if (isFileUrl(rawUrl)) {
      assertLocalAllowed();
      return openLocalFile(String(rawUrl).trim(), options);
    }
    const url = safeUrl(rawUrl, resourceHostAllowed).toString();
    const original = options.preferOriginal === false ? '' : originalImageUrl(url);
    if (original) {
      try { return await requestResource(original, options); } catch (error) {
        if (options.signal?.aborted) throw error;
      }
    }
    return requestResource(url, options);
  }

  return {
    fetchArticleHtml, fetchResource, localPathFor, resourceAllowed, articleHostAllowed, resourceHostAllowed, limits: config
  };
}
