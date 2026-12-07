import test from 'node:test';
import assert from 'node:assert/strict';
import { dedupeKey, extensionFromUrl, normalizeUrl, parseWeChatArticle, scriptValue } from '../lib/parser.js';

const sourceUrl = 'https://mp.weixin.qq.com/s/example';
const fixture = `<!doctype html><html><head>
  <meta property="og:title" content="一篇测试文章">
  <meta property="og:image" content="https://mmbiz.qpic.cn/cover/0?wx_fmt=jpeg">
  <meta name="author" content="测试公众号">
</head><body>
  <div id="js_content">
    <img data-src="https://mmbiz.qpic.cn/body/1?wx_fmt=png" data-w="1080" alt="正文图">
    <mp-miniprogram data-miniprogram-imageurl="https://mmbiz.qpic.cn/card/2?wx_fmt=jpg">
      <img data-src="https://mmbiz.qpic.cn/card/2?wx_fmt=jpg">
    </mp-miniprogram>
    <video data-src="https://mpvideo.qpic.cn/video/3.mp4" poster="https://mmbiz.qpic.cn/poster/3?wx_fmt=webp"></video>
    <a href="https://res.wx.qq.com/files/guide.pdf">资料</a>
  </div>
</body></html>`;

test('parses article metadata and classifies resources', () => {
  const result = parseWeChatArticle(fixture, sourceUrl);
  assert.equal(result.article.title, '一篇测试文章');
  assert.equal(result.article.author, '测试公众号');
  assert.equal(result.counts.head, 1);
  assert.equal(result.counts.card, 1);
  assert.equal(result.counts.image, 2);
  assert.equal(result.counts.video, 1);
  assert.equal(result.counts.file, 1);
  assert.equal(result.total, 6);
});

test('normalizes protocol-relative URLs and rejects unsafe schemes', () => {
  assert.equal(normalizeUrl('//mmbiz.qpic.cn/a/1', sourceUrl), 'https://mmbiz.qpic.cn/a/1');
  assert.equal(normalizeUrl('javascript:alert(1)', sourceUrl), '');
  assert.equal(normalizeUrl(' JavaScript:alert(1)', sourceUrl), '');
  assert.equal(normalizeUrl('vbscript:x', sourceUrl), '');
  assert.equal(normalizeUrl('data:image/png;base64,abc', sourceUrl), '');
  assert.equal(normalizeUrl('ftp://mmbiz.qpic.cn/a', sourceUrl), '');
  assert.equal(normalizeUrl('https://mmbiz.qpic.cn/a?x=1&amp;y=2#frag', sourceUrl), 'https://mmbiz.qpic.cn/a?x=1&y=2');
  assert.equal(normalizeUrl(undefined, sourceUrl), '');
  assert.equal(normalizeUrl('http://[bad', sourceUrl), '');
});

test('scriptValue only matches whole variable names', () => {
  const html = `<script>
    var select = "wrong"; var effect = 'wrong';
    var ct = "1700000000";
    var nickname = htmlDecode("测试号");
    var msg_title = 'He said "hi"';
  </script>`;
  assert.equal(scriptValue(html, 'ct'), '1700000000');
  assert.equal(scriptValue(html, 'nickname'), '测试号');
  assert.equal(scriptValue(html, 'msg_title'), 'He said "hi"');
  assert.equal(scriptValue(html, 'missing'), '');
  assert.equal(scriptValue('obj.ct = "1"', 'ct'), '', 'property assignment is not a variable');
});

test('scriptValue decodes JavaScript escapes', () => {
  assert.equal(scriptValue(String.raw`var msg_cdn_url = "https:\/\/mmbiz.qpic.cn\/a\/0\x3fwx_fmt=png";`, 'msg_cdn_url'),
    'https://mmbiz.qpic.cn/a/0?wx_fmt=png');
  assert.equal(scriptValue(String.raw`var msg_desc = 'it\'s 中';`, 'msg_desc'), "it's 中");
});

test('publishedAt comes from ct and ignores look-alike variables', () => {
  const html = `<html><body><script>var select = "123"; var ct = "1700000000";</script></body></html>`;
  assert.equal(parseWeChatArticle(html, sourceUrl).article.publishedAt, '2023-11-14T22:13:20.000Z');
  const noTime = parseWeChatArticle('<script>var select = "123";</script>', sourceUrl);
  assert.equal(noTime.article.publishedAt, '');
});

test('falls back to defaults for an empty page', () => {
  const result = parseWeChatArticle('', sourceUrl);
  assert.equal(result.article.title, '未命名页面');
  assert.equal(result.article.author, '微信公众号');
  assert.equal(parseWeChatArticle('', 'https://example.com/post').article.author, 'example.com', 'other sites fall back to the host');
  assert.equal(result.total, 0);
  assert.deepEqual(result.counts, { head: 0, card: 0, image: 0, video: 0, audio: 0, file: 0 });
});

test('strips the WeChat platform suffix from <title>', () => {
  const result = parseWeChatArticle('<title>标题 - 微信公众平台</title>', sourceUrl);
  assert.equal(result.article.title, '标题');
});

test('deduplicates the same qpic image across sizes and tracking params', () => {
  const html = `<div id="js_content">
    <img data-src="https://mmbiz.qpic.cn/mmbiz_png/abc/640?wx_fmt=png&from=appmsg&tp=webp&wxfrom=5&wx_lazy=1">
    <img data-src="https://mmbiz.qpic.cn/mmbiz_png/abc/0?wx_fmt=png">
    <img src="https://mmbiz.qpic.cn/mmbiz_png/def/640?wx_fmt=png">
  </div>`;
  const result = parseWeChatArticle(html, sourceUrl);
  assert.equal(result.counts.image, 2);
  assert.equal(dedupeKey('https://mmbiz.qpic.cn/x/AB/640?a=1'), dedupeKey('https://mmbiz.qpic.cn/x/ab/0'));
  assert.equal(dedupeKey('https://res.wx.qq.com/a.pdf?tp=webp&v=2'), 'https://res.wx.qq.com/a.pdf?v=2');
  assert.equal(dedupeKey('not a url'), 'not a url');
});

test('renames resources whose type was upgraded so names match their type', () => {
  const html = `<html><head><meta property="og:image" content="https://mmbiz.qpic.cn/hero/640?wx_fmt=png"></head>
    <body><img data-src="https://mmbiz.qpic.cn/a/640?wx_fmt=png">
    <img class="rich_media_thumb" data-src="https://mmbiz.qpic.cn/a/0?wx_fmt=png">
    <img data-src="https://mmbiz.qpic.cn/b/640?wx_fmt=png"></body></html>`;
  const result = parseWeChatArticle(html, sourceUrl);
  const names = result.resources.map(item => `${item.type}:${item.name}`);
  assert.deepEqual(names, ['head:头图-01.png', 'head:头图-02.png', 'image:正文图片-01.png']);
  assert.equal(new Set(result.resources.map(item => item.name)).size, result.resources.length, 'names are unique');
  assert.equal(new Set(result.resources.map(item => item.id)).size, result.resources.length, 'ids are unique');
});

test('detects background images, audio and video sources', () => {
  const html = `<div id="js_content">
    <section style="background-image: url(&quot;https://mmbiz.qpic.cn/bg/640?wx_fmt=png&quot;)"></section>
    <section data-card-type="x" style="background:url( 'https://mmbiz.qpic.cn/cardbg/640' )"></section>
    <mpvoice data-src="https://res.wx.qq.com/voice/1.mp3"></mpvoice>
    <audio><source src="https://res.wx.qq.com/v/clip.mp4"></audio>
    <mp-video data-url="https://mpvideo.qpic.cn/v/2.mp4"></mp-video>
    <a href="/files/manual.docx">说明书</a>
    <a href="https://example.com/page.html">普通链接</a>
  </div>`;
  const result = parseWeChatArticle(html, sourceUrl);
  const byUrl = Object.fromEntries(result.resources.map(item => [item.url, item.type]));
  assert.equal(byUrl['https://mmbiz.qpic.cn/bg/640?wx_fmt=png'], 'image');
  assert.equal(byUrl['https://mmbiz.qpic.cn/cardbg/640'], 'card');
  assert.equal(byUrl['https://res.wx.qq.com/voice/1.mp3'], 'audio');
  assert.equal(byUrl['https://res.wx.qq.com/v/clip.mp4'], 'video');
  assert.equal(byUrl['https://mpvideo.qpic.cn/v/2.mp4'], 'video');
  assert.equal(byUrl['https://mp.weixin.qq.com/files/manual.docx'], 'file');
  assert.equal(byUrl['https://example.com/page.html'], undefined);
  const file = result.resources.find(item => item.type === 'file');
  assert.equal(file.alt, '说明书');
});

test('extensionFromUrl prefers wx_fmt, then path, then fallback', () => {
  assert.equal(extensionFromUrl('https://mmbiz.qpic.cn/a/0?wx_fmt=jpeg'), 'jpg');
  assert.equal(extensionFromUrl('https://mmbiz.qpic.cn/a/0?format=PNG'), 'png');
  assert.equal(extensionFromUrl('https://res.wx.qq.com/a/b.PDF'), 'pdf');
  assert.equal(extensionFromUrl('https://mmbiz.qpic.cn/a/0?wx_fmt=../../x', 'bin'), 'bin');
  assert.equal(extensionFromUrl('nonsense', 'jpg'), 'jpg');
});

test('records width, height and alt text', () => {
  const result = parseWeChatArticle('<img data-src="https://mmbiz.qpic.cn/a/1" data-w="1080" data-h="720" alt="  多   空格 ">', sourceUrl);
  assert.equal(result.resources[0].width, 1080);
  assert.equal(result.resources[0].height, 720);
  assert.equal(result.resources[0].alt, '多 空格');
});

test('handles a large article within a reasonable time', () => {
  const images = Array.from({ length: 2000 }, (_, i) => `<img data-src="https://mmbiz.qpic.cn/x/${i}/640?wx_fmt=png">`).join('');
  const started = performance.now();
  const result = parseWeChatArticle(`<div id="js_content">${images}</div>`, sourceUrl);
  assert.equal(result.counts.image, 2000);
  assert.ok(performance.now() - started < 3000, 'parses 2000 images in under 3s');
});

test('parses the realistic fixture article end to end', async () => {
  const { readFileSync } = await import('node:fs');
  const html = readFileSync(new URL('./fixtures/article.html', import.meta.url), 'utf8');
  const result = parseWeChatArticle(html, 'https://mp.weixin.qq.com/s/fixture');
  assert.deepEqual(result.article, {
    title: '示例文章：WeGet 回归测试',
    author: 'WeGet 测试号',
    description: '用于端到端测试的离线文章样本',
    publishedAt: '2025-12-01T00:00:00.000Z',
    sourceUrl: 'https://mp.weixin.qq.com/s/fixture'
  });
  assert.deepEqual(result.counts, { head: 1, card: 2, image: 4, video: 1, audio: 1, file: 1 });
  assert.deepEqual(result.resources.map(item => item.name), [
    '头图-01.jpg', '卡片图-01.jpg', '正文图片-01.png', '正文图片-02.gif', '卡片图-02.png',
    '正文图片-03.jpg', '正文图片-04.jpg', '视频-01.mp4', '音频-01.mp3', '其他文件-01.pdf'
  ]);
  assert.ok(!result.resources.some(item => item.url.startsWith('data:')));
});
