// 此文件由 scripts/sync-shared.mjs 从 lib/parser.js 生成，请修改源文件后运行 npm run sync:shared。
import crypto from 'node:crypto';
import * as cheerio from 'cheerio';

const TYPE_LABELS = {
  head: '头图',
  card: '卡片图',
  image: '正文图片',
  video: '视频',
  audio: '音频',
  file: '其他文件'
};

const FILE_EXTENSIONS = new Set([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'zip', 'rar', '7z',
  'txt', 'csv', 'epub', 'apk'
]);

const TRACKING_PARAMS = ['tp', 'wxfrom', 'wx_lazy', 'wx_co', 'from', 'watermark'];

function decodeScriptString(value = '') {
  try {
    return JSON.parse(`"${value.replace(/(^|[^\\])"/g, '$1\\"')}"`);
  } catch {
    return value
      .replace(/\\x([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\(['"/\\])/g, '$1');
  }
}

/**
 * 读取页面脚本里的 `name = "..."` 赋值。
 * 只匹配完整变量名（`ct` 不会命中 `select`），引号必须成对，兼容 `htmlDecode("...")` 写法。
 */
export function scriptValue(html, name) {
  const pattern = new RegExp(String.raw`(?<![\w$.])${name}\s*=\s*(?:htmlDecode\(\s*)?(["'])((?:\\.|(?!\1)[^\\])*)\1`);
  const match = String(html).match(pattern);
  return match ? decodeScriptString(match[2]) : '';
}

function cleanText(value = '') {
  return String(value).replace(/\s+/g, ' ').trim();
}

export function normalizeUrl(raw, baseUrl) {
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/&amp;/g, '&').replace(/^['"]|['"]$/g, '');
  if (!cleaned || /^(data|javascript|blob|vbscript):/i.test(cleaned)) return '';
  try {
    const url = new URL(cleaned.startsWith('//') ? `https:${cleaned}` : cleaned, baseUrl);
    // 本地网页（file://）里的相对路径会解析成 file:// 地址，只有基准本身是本地文件时才保留；
    // 网络页面里写的 file:// 链接一律丢弃。
    const localAllowed = url.protocol === 'file:' && /^file:/i.test(String(baseUrl ?? ''));
    if (!['http:', 'https:'].includes(url.protocol) && !localAllowed) return '';
    url.hash = '';
    return url.toString();
  } catch {
    return '';
  }
}

export function extensionFromUrl(resourceUrl, fallback = '') {
  try {
    const url = new URL(resourceUrl);
    const format = url.searchParams.get('wx_fmt') || url.searchParams.get('format');
    if (format && /^[a-z0-9]{2,5}$/i.test(format)) return format.toLowerCase().replace('jpeg', 'jpg');
    const match = url.pathname.match(/\.([a-z0-9]{2,5})$/i);
    if (match) return match[1].toLowerCase().replace('jpeg', 'jpg');
  } catch {
    // Keep the caller-provided fallback.
  }
  return fallback;
}

/**
 * 去重键：同一张腾讯图床图片常以不同压缩尺寸（/640、/0）和统计参数出现多次，
 * 它们指向同一张原图，应视为一项资源。
 */
export function dedupeKey(url) {
  try {
    const parsed = new URL(url);
    if (/(^|\.)qpic\.cn$/i.test(parsed.hostname)) {
      return `${parsed.hostname}${parsed.pathname.replace(/\/\d+$/, '')}`.toLowerCase();
    }
    TRACKING_PARAMS.forEach(param => parsed.searchParams.delete(param));
    return parsed.toString();
  } catch {
    return url;
  }
}

function resourceName(type, index, url) {
  const extension = extensionFromUrl(url, type === 'video' ? 'mp4' : type === 'audio' ? 'mp3' : type === 'file' ? 'bin' : 'jpg');
  return `${TYPE_LABELS[type]}-${String(index).padStart(2, '0')}.${extension}`;
}

function looksLikeCard($, element) {
  const node = $(element);
  return Boolean(node.closest([
    'mp-miniprogram', 'mp-common-product', 'mp-shop-card', 'mp-weapp',
    '.weapp_card', '.js_product_container', '.goods_card', '.js_miniprogram_container',
    '[data-miniprogram-appid]', '[data-card-type]'
  ].join(',')).length);
}

function resourceId(url, type) {
  return crypto.createHash('sha256').update(`${type}:${url}`).digest('hex').slice(0, 16);
}

// 没有作者信息时：微信文章显示“微信公众号”，其他网页显示域名，本地网页留空由调用方处理。
function defaultAuthor(sourceUrl) {
  try {
    const { hostname } = new URL(sourceUrl);
    if (/(^|\.)weixin\.qq\.com$/i.test(hostname)) return '微信公众号';
    return hostname;
  } catch {
    return '';
  }
}

export function parseWeChatArticle(html, sourceUrl) {
  const $ = cheerio.load(html);
  const title = cleanText(
    $('meta[property="og:title"]').attr('content') ||
    $('#activity-name').text() || scriptValue(html, 'msg_title') || $('title').text()
  ).replace(/\s*[-—_]\s*微信公众平台\s*$/i, '');
  const author = cleanText(
    $('meta[name="author"]').attr('content') || $('#js_name').text() ||
    scriptValue(html, 'nickname') || scriptValue(html, 'author')
  );
  const description = cleanText(
    $('meta[property="og:description"]').attr('content') ||
    $('meta[name="description"]').attr('content') || scriptValue(html, 'msg_desc')
  );
  const timestamp = Number(scriptValue(html, 'ct'));
  const publishedAt = Number.isFinite(timestamp) && timestamp > 0
    ? new Date(timestamp * 1000).toISOString()
    : '';

  const collected = [];
  const seen = new Map();

  const add = (rawUrl, type, extra = {}) => {
    const url = normalizeUrl(rawUrl, sourceUrl);
    if (!url) return;
    const key = dedupeKey(url);
    const existing = seen.get(key);
    if (existing) {
      if ((type === 'head' && existing.type !== 'head') || (type === 'card' && existing.type === 'image')) {
        existing.type = type;
      }
      if (!existing.alt && extra.alt) existing.alt = cleanText(extra.alt);
      return;
    }
    const resource = {
      type,
      url,
      alt: cleanText(extra.alt || ''),
      width: Number(extra.width) || null,
      height: Number(extra.height) || null,
      source: extra.source || ''
    };
    seen.set(key, resource);
    collected.push(resource);
  };

  const headCandidates = [
    $('meta[property="og:image"]').attr('content'),
    $('meta[name="twitter:image"]').attr('content'),
    scriptValue(html, 'msg_cdn_url'),
    scriptValue(html, 'cdn_url')
  ];
  headCandidates.forEach(url => add(url, 'head', { source: '页面头图' }));

  $('[data-miniprogram-imageurl], [data-card-image], [data-cover], [data-coverurl]').each((_, element) => {
    for (const attr of ['data-miniprogram-imageurl', 'data-card-image', 'data-cover', 'data-coverurl']) {
      add($(element).attr(attr), 'card', { source: '小程序 / 商品卡片' });
    }
  });

  $('img').each((_, element) => {
    const node = $(element);
    const rawUrl = node.attr('data-src') || node.attr('data-original') || node.attr('data-backsrc') || node.attr('src');
    let type = 'image';
    if (looksLikeCard($, element)) type = 'card';
    const classes = `${node.attr('class') || ''} ${node.attr('id') || ''}`;
    if (/cover|cdn_url|rich_media_thumb/i.test(classes)) type = 'head';
    add(rawUrl, type, {
      alt: node.attr('alt') || node.attr('data-title'),
      width: node.attr('data-w') || node.attr('width'),
      height: node.attr('data-h') || node.attr('height'),
      source: type === 'card' ? '卡片内图片' : '页面正文'
    });
  });

  $('[style*="url("]').each((_, element) => {
    const style = $(element).attr('style') || '';
    for (const match of style.matchAll(/url\(\s*["']?([^)'"\s]+)/gi)) {
      add(match[1], looksLikeCard($, element) ? 'card' : 'image', { source: '背景图片' });
    }
  });

  $('video, iframe, mpvideo, mp-video').each((_, element) => {
    const node = $(element);
    add(node.attr('poster') || node.attr('data-poster'), 'image', { source: '视频封面' });
    for (const attr of ['data-src', 'src', 'data-url', 'data-video-url']) {
      add(node.attr(attr), 'video', { source: '页面视频' });
    }
  });

  $('audio, source, mpvoice, mp-audio, qqmusic').each((_, element) => {
    const node = $(element);
    for (const attr of ['data-src', 'src', 'data-url', 'data-audio-url']) {
      const value = node.attr(attr);
      const ext = extensionFromUrl(normalizeUrl(value, sourceUrl));
      add(value, /^(mp4|mov|m3u8|webm)$/i.test(ext) ? 'video' : 'audio', { source: '页面音频' });
    }
  });

  $('a[href]').each((_, element) => {
    const href = normalizeUrl($(element).attr('href'), sourceUrl);
    const extension = extensionFromUrl(href);
    if (FILE_EXTENSIONS.has(extension)) add(href, 'file', { alt: $(element).text(), source: '附件链接' });
  });

  // 类型可能在收集过程中被升级（如正文图同时是头图），所以最后再统一编号命名，保证名称与类型一致且不重复。
  const counts = Object.fromEntries(Object.keys(TYPE_LABELS).map(type => [type, 0]));
  const resources = collected.map(item => {
    counts[item.type] += 1;
    return {
      id: resourceId(item.url, item.type),
      type: item.type,
      typeLabel: TYPE_LABELS[item.type],
      url: item.url,
      name: resourceName(item.type, counts[item.type], item.url),
      alt: item.alt,
      width: item.width,
      height: item.height,
      source: item.source
    };
  });

  return {
    article: {
      title: title || '未命名页面',
      author: author || defaultAuthor(sourceUrl),
      description,
      publishedAt,
      sourceUrl
    },
    resources,
    counts,
    total: resources.length
  };
}

export { TYPE_LABELS };
