// 此文件由 scripts/sync-shared.mjs 从 lib/security.js 生成，请修改源文件后运行 npm run sync:shared。
import crypto from 'node:crypto';

const ARTICLE_HOSTS = new Set(['mp.weixin.qq.com', 'weixin.qq.com']);
const RESOURCE_DOMAINS = ['qpic.cn', 'qlogo.cn', 'qq.com', 'gtimg.com', 'wxaurl.cn'];
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

export function isArticleHost(hostname = '') {
  return ARTICLE_HOSTS.has(String(hostname).toLowerCase());
}

export function isResourceHost(hostname = '') {
  const host = String(hostname).toLowerCase();
  return RESOURCE_DOMAINS.some(domain => host === domain || host.endsWith(`.${domain}`));
}

/** 不限制域名（宽松模式使用），仍要求 http/https 且不含账号信息。 */
export function anyHost() {
  return true;
}

function ipv4ToInt(address) {
  return address.split('.').reduce((total, part) => (total << 8) + Number(part), 0) >>> 0;
}

const PRIVATE_IPV4 = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]
].map(([base, bits]) => [ipv4ToInt(base), bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0]);

/** 是否为本机、内网、链路本地、组播等不应被服务端代为访问的地址。 */
export function isPrivateAddress(address = '') {
  const value = String(address).toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateAddress(mapped[1]);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(value)) {
    const ip = ipv4ToInt(value);
    return PRIVATE_IPV4.some(([base, mask]) => ((ip & mask) >>> 0) === base);
  }
  if (value.includes(':')) {
    return value === '::' || value === '::1' || /^f[cd]/.test(value) || /^fe[89ab]/.test(value) || /^ff/.test(value);
  }
  return false;
}

/** 校验 URL 的协议与域名；不通过时抛出 status=400 的错误。 */
export function safeUrl(raw, hostValidator) {
  let url;
  try { url = new URL(String(raw ?? '')); } catch { throw inputError('链接格式不正确'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw inputError('仅支持 HTTP 或 HTTPS 链接');
  if (url.username || url.password) throw inputError('链接不能包含账号信息');
  if (!hostValidator(url.hostname)) throw inputError('该链接不在允许的微信域名范围内');
  return url;
}

function inputError(message) {
  return Object.assign(new Error(message), { status: 400, expose: true });
}

/**
 * 资源地址签名。令牌格式为 `<过期时间(36 进制毫秒)>.<HMAC>`，
 * 过期或被篡改的令牌一律拒绝。兼容旧调用方式 createSigner('secret')。
 */
export function createSigner(options = {}) {
  const { secret = crypto.randomBytes(32).toString('hex'), ttlMs = 6 * 60 * 60 * 1000, now = Date.now } =
    typeof options === 'string' ? { secret: options } : options;
  const mac = (url, expires) => crypto.createHmac('sha256', secret).update(`${expires}\n${url}`).digest('base64url');

  const sign = url => {
    const expires = (now() + ttlMs).toString(36);
    return `${expires}.${mac(String(url), expires)}`;
  };

  const verify = (url, token = '') => {
    if (typeof token !== 'string') return false;
    const [expires, signature, extra] = token.split('.');
    if (!expires || !signature || extra !== undefined || !/^[0-9a-z]{1,12}$/.test(expires)) return false;
    if (parseInt(expires, 36) < now()) return false;
    const expected = Buffer.from(mac(String(url), expires));
    const actual = Buffer.from(signature);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  };

  return { sign, verify };
}

/** 生成在 Windows / macOS / Linux 上都安全的文件名（不含路径分隔符）。 */
export function sanitizeFilename(value = 'resource', fallback = 'resource') {
  let name = String(value ?? '')
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '');
  if (WINDOWS_RESERVED.test(name)) name = `_${name}`;
  name = Array.from(name).slice(0, 100).join('').replace(/[. ]+$/, '');
  return name || fallback;
}

/** RFC 6266 / RFC 5987 的 Content-Disposition，同时给出 ASCII 回退名。 */
export function contentDisposition(filename, inline = false) {
  const safe = sanitizeFilename(filename);
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(safe).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** 只有这些类型允许在本站源下内联展示，其余一律按附件下载，防止 HTML/SVG 借代理执行脚本。 */
export function isInlineSafeType(contentType = '') {
  const type = String(contentType).split(';')[0].trim().toLowerCase();
  if (type === 'image/svg+xml') return false;
  return /^(image|video|audio)\/[a-z0-9.+-]+$/.test(type);
}
