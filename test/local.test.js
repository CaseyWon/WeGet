import { EventEmitter } from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { text } from 'node:stream/consumers';
import { pathToFileURL } from 'node:url';
import { createFetcher } from '../lib/fetcher.js';
import {
  isFileUrl, localContentType, localPathFromInput, localTypeOf, openLocalFile, readLocalSource, revealCommand, revealLocalPath
} from '../lib/local.js';
import { createSigner } from '../lib/security.js';
import { parseWeChatArticle } from '../lib/parser.js';
import { PNG_BYTES, readZip, startTestServer, testConfig } from './helpers.js';

async function withFolder(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'weget-local-'));
  try {
    await writeFile(path.join(root, 'b-photo.png'), PNG_BYTES);
    await writeFile(path.join(root, 'a-clip.mp4'), 'video-bytes');
    await writeFile(path.join(root, 'song.mp3'), 'audio-bytes');
    await writeFile(path.join(root, 'notes.txt'), '你好，本地文件');
    await writeFile(path.join(root, '.hidden'), 'secret');
    await mkdir(path.join(root, '子文件夹'));
    await writeFile(path.join(root, '子文件夹', 'deep.jpg'), PNG_BYTES);
    await writeFile(path.join(root, 'page.html'), `<html><head><title>本地网页</title></head><body>
      <img src="b-photo.png" alt="相对路径图片"><img src="https://example.com/remote.png">
      <video src="a-clip.mp4"></video></body></html>`);
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('localPathFromInput recognises local paths and leaves web links alone', () => {
  const home = os.homedir();
  assert.equal(localPathFromInput('D:\\照片'), path.resolve('D:\\照片'));
  assert.equal(localPathFromInput('"C:\\a b\\c.png"'), path.resolve('C:\\a b\\c.png'), 'strips Explorer quotes');
  assert.equal(localPathFromInput('  d:/x  '), path.resolve('d:/x'));
  assert.equal(localPathFromInput('E:'), path.resolve('E:\\'));
  assert.equal(localPathFromInput('~/Pictures'), path.join(home, 'Pictures'));
  assert.equal(localPathFromInput('/tmp/a'), path.resolve('/tmp/a'));
  assert.equal(localPathFromInput('\\\\nas\\share\\x'), path.resolve('\\\\nas\\share\\x'));
  assert.ok(localPathFromInput(pathToFileURL(path.join(home, 'x.png')).toString()).endsWith('x.png'));
  for (const raw of ['https://mp.weixin.qq.com/s/x', 'http://127.0.0.1:8765/', '//cdn.example.com/a', 'mp.weixin.qq.com', '', null]) {
    assert.equal(localPathFromInput(raw), '', String(raw));
  }
  assert.equal(isFileUrl(' file:///C:/x'), true);
  assert.equal(isFileUrl('https://x'), false);
});

test('classifies local files by extension', () => {
  assert.equal(localTypeOf('a.JPG'), 'image');
  assert.equal(localTypeOf('a.heic'), 'image');
  assert.equal(localTypeOf('a.mkv'), 'video');
  assert.equal(localTypeOf('a.flac'), 'audio');
  assert.equal(localTypeOf('a.docx'), 'file');
  assert.equal(localTypeOf('noext'), 'file');
  assert.equal(localContentType('a.png'), 'image/png');
  assert.equal(localContentType('a.unknown'), 'application/octet-stream');
});

test('lists a folder breadth-first, including subfolders, skipping hidden files', async () => {
  await withFolder(async root => {
    const result = await readLocalSource(root);
    assert.equal(result.article.local, true);
    assert.equal(result.article.title, path.basename(root));
    assert.equal(result.article.author, '本地文件夹');
    assert.equal(result.article.sourceUrl, pathToFileURL(root).toString());
    const names = result.resources.map(item => item.name);
    assert.deepEqual(names, ['a-clip.mp4', 'b-photo.png', 'notes.txt', 'page.html', 'song.mp3', '子文件夹/deep.jpg']);
    assert.deepEqual(result.counts, { head: 0, card: 0, image: 2, video: 1, audio: 1, file: 2 });
    assert.equal(result.total, 6);
    const deep = result.resources.at(-1);
    assert.equal(deep.typeLabel, '图片');
    assert.equal(deep.source, '本地 · 子文件夹');
    assert.equal(deep.size, PNG_BYTES.length);
    assert.ok(deep.url.startsWith('file:'));
    assert.equal(new Set(result.resources.map(item => item.id)).size, 6, 'ids are unique');
  });
});

test('caps very large folders and reports truncation', async () => {
  await withFolder(async root => {
    const result = await readLocalSource(root, { maxFiles: 2 });
    assert.equal(result.total, 2);
    assert.equal(result.article.truncated, true);
    assert.match(result.article.description, /只列出了前 2 个/);
    const shallow = await readLocalSource(root, { maxDepth: 0 });
    assert.equal(shallow.total, 5);
    assert.equal(shallow.article.truncated, true);
  });
});

test('parses a local HTML page and resolves relative media to file URLs', async () => {
  await withFolder(async root => {
    const result = await readLocalSource(path.join(root, 'page.html'));
    assert.equal(result.article.title, '本地网页');
    assert.equal(result.article.author, '本地网页');
    const urls = result.resources.map(item => item.url);
    assert.ok(urls.includes(pathToFileURL(path.join(root, 'b-photo.png')).toString()));
    assert.ok(urls.includes(pathToFileURL(path.join(root, 'a-clip.mp4')).toString()));
    assert.ok(urls.includes('https://example.com/remote.png'));
  });
});

test('web pages cannot smuggle file:// links into results', () => {
  const html = '<img src="file:///C:/Windows/win.ini"><a href="file:///etc/passwd.txt">x</a><img src="/a.png">';
  const result = parseWeChatArticle(html, 'https://example.com/post');
  assert.deepEqual(result.resources.map(item => item.url), ['https://example.com/a.png']);
});

test('returns a single file as one resource and reports missing paths', async () => {
  await withFolder(async root => {
    const single = await readLocalSource(path.join(root, 'notes.txt'));
    assert.equal(single.total, 1);
    assert.equal(single.article.author, '本地文件');
    assert.equal(single.resources[0].name, 'notes.txt');
    await assert.rejects(readLocalSource(path.join(root, 'missing')), error => error.status === 404 && error.expose === true);
  });
});

test('opens local files as streams and refuses folders', async () => {
  await withFolder(async root => {
    const resource = await openLocalFile(pathToFileURL(path.join(root, 'notes.txt')).toString());
    assert.equal(resource.local, true);
    assert.equal(resource.contentType, 'text/plain; charset=utf-8');
    assert.equal(resource.contentLength, Buffer.byteLength('你好，本地文件'));
    assert.equal(await text(resource.body), '你好，本地文件');
    await assert.rejects(openLocalFile(pathToFileURL(root).toString()), error => error.code === 'NOT_A_FILE');
    const controller = new AbortController();
    controller.abort(new Error('stop'));
    await assert.rejects(openLocalFile(pathToFileURL(path.join(root, 'notes.txt')).toString(), { signal: controller.signal }), /stop/);
  });
});

test('fetcher reads file URLs and honours allowLocalFiles', async () => {
  await withFolder(async root => {
    const fileUrl = pathToFileURL(path.join(root, 'notes.txt')).toString();
    const open = createFetcher({ fetch: () => { throw new Error('network should not be used'); } });
    assert.equal(open.localPathFor(root), root);
    assert.equal(open.localPathFor('https://mp.weixin.qq.com/s/x'), '');
    assert.equal(open.resourceAllowed(fileUrl), true);
    assert.equal(open.resourceAllowed('https://example.com/a.png'), true);
    assert.equal(open.resourceAllowed('not a url'), false);
    assert.equal(await text((await open.fetchResource(fileUrl)).body), '你好，本地文件');

    const closed = createFetcher({ limits: { allowLocalFiles: false } });
    assert.throws(() => closed.localPathFor(root), error => error.status === 403 && error.code === 'LOCAL_DISABLED');
    assert.equal(closed.resourceAllowed(fileUrl), false);
    await assert.rejects(closed.fetchResource(fileUrl), error => error.code === 'LOCAL_DISABLED');
  });
});

test('API lists a local folder, serves its files and zips them', async () => {
  await withFolder(async root => {
    const server = await startTestServer({ fetch: () => { throw new Error('network should not be used'); } });
    try {
      const response = await server.post('/api/parse', { url: `"${root}"` });
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.article.local, true);
      assert.equal(body.total, 6);
      const photo = body.resources.find(item => item.name === 'b-photo.png');
      assert.ok(photo.previewUrl.endsWith('&inline=1'));

      const preview = await fetch(`${server.base}${photo.previewUrl}`);
      assert.equal(preview.status, 200);
      assert.equal(preview.headers.get('content-type'), 'image/png');
      assert.match(preview.headers.get('content-disposition'), /^inline;/);
      assert.deepEqual(Buffer.from(await preview.arrayBuffer()), PNG_BYTES);

      const selection = body.resources.filter(item => ['notes.txt', '子文件夹/deep.jpg'].includes(item.name))
        .map(({ url, token, name }) => ({ url, token, name }));
      const zip = await server.post('/api/download', { resources: selection });
      assert.equal(zip.status, 200);
      const files = readZip(Buffer.from(await zip.arrayBuffer()));
      assert.equal(files['notes.txt'].toString(), '你好，本地文件');
      assert.deepEqual(files['子文件夹-deep.jpg'], PNG_BYTES);

      const forged = await fetch(`${server.base}/api/resource?url=${encodeURIComponent(pathToFileURL(path.join(root, '.hidden')))}&token=bad`);
      assert.equal(forged.status, 403, 'unsigned local paths are refused');
      const missing = await server.post('/api/parse', { url: path.join(root, 'nope') });
      assert.equal(missing.status, 404);
      assert.match((await missing.json()).error, /找不到路径/);
    } finally {
      await server.close();
    }
  });
});

test('local resources are not capped by the network resource size limit', async () => {
  await withFolder(async root => {
    const server = await startTestServer({ config: testConfig({ maxResourceBytes: 4 }) });
    try {
      const body = await (await server.post('/api/parse', { url: root })).json();
      const notes = body.resources.find(item => item.name === 'notes.txt');
      const download = await fetch(`${server.base}${notes.downloadUrl}`);
      assert.equal(download.status, 200);
      assert.equal(await download.text(), '你好，本地文件');
      const zip = await server.post('/api/download', { resources: [{ url: notes.url, token: notes.token, name: notes.name }] });
      assert.equal(readZip(Buffer.from(await zip.arrayBuffer()))['notes.txt'].toString(), '你好，本地文件');
    } finally {
      await server.close();
    }
  });
});

test('ALLOW_LOCAL_FILES=false turns local reading off', async () => {
  await withFolder(async root => {
    const server = await startTestServer({ config: testConfig({ allowLocalFiles: false }) });
    try {
      const response = await server.post('/api/parse', { url: root });
      assert.equal(response.status, 403);
      assert.equal((await response.json()).code, 'LOCAL_DISABLED');
    } finally {
      await server.close();
    }
  });
});

function fakeSpawn({ fail } = {}) {
  const calls = [];
  const spawn = (command, args, options) => {
    calls.push({ command, args, options });
    const child = new EventEmitter();
    child.unref = () => { child.unrefed = true; };
    process.nextTick(() => (fail ? child.emit('error', new Error('ENOENT')) : child.emit('spawn')));
    return child;
  };
  return { spawn, calls };
}

test('revealCommand selects files and opens folders on every platform', () => {
  assert.deepEqual(revealCommand(String.raw`C:\a b\c.png`, false, 'win32'),
    { command: 'explorer.exe', args: [String.raw`/select,"C:\a b\c.png"`], verbatim: true });
  assert.deepEqual(revealCommand(String.raw`C:\a b`, true, 'win32'), { command: 'explorer.exe', args: [String.raw`C:\a b`], verbatim: false });
  assert.deepEqual(revealCommand('/x/y.png', false, 'darwin').args, ['-R', '/x/y.png']);
  assert.deepEqual(revealCommand('/x', true, 'darwin').args, ['/x']);
  assert.equal(revealCommand('/x/y.png', false, 'linux').command, 'xdg-open');
  assert.deepEqual(revealCommand('/x/y.png', false, 'linux').args, ['/x']);
});

test('revealLocalPath launches the file manager and reports failures', async () => {
  await withFolder(async root => {
    const file = path.join(root, 'notes.txt');
    const { spawn, calls } = fakeSpawn();
    const result = await revealLocalPath(pathToFileURL(file).toString(), { spawn, platform: 'win32' });
    assert.deepEqual(result, { path: file, isDirectory: false });
    assert.deepEqual(calls[0].args, [`/select,"${file}"`]);
    assert.equal(calls[0].options.windowsVerbatimArguments, true);
    assert.equal(calls[0].options.detached, true);

    await revealLocalPath(pathToFileURL(root).toString(), { spawn, platform: 'win32' });
    assert.deepEqual(calls[1].args, [root]);

    await assert.rejects(revealLocalPath(pathToFileURL(path.join(root, 'nope')).toString(), { spawn }), error => error.status === 404);
    await assert.rejects(revealLocalPath(pathToFileURL(file).toString(), fakeSpawn({ fail: true })), error => error.code === 'REVEAL_FAILED');
  });
});

test('API /api/reveal opens signed local paths only', async () => {
  await withFolder(async root => {
    const revealed = [];
    const config = testConfig();
    const server = await startTestServer({ config, reveal: async url => { revealed.push(url); } });
    try {
      const body = await (await server.post('/api/parse', { url: root })).json();
      assert.ok(body.article.revealToken, 'local sources carry a reveal token');
      const notes = body.resources.find(item => item.name === 'notes.txt');

      const ok = await server.post('/api/reveal', { url: notes.url, token: notes.token });
      assert.equal(ok.status, 200);
      assert.deepEqual(await ok.json(), { ok: true });
      const folder = await server.post('/api/reveal', { url: body.article.sourceUrl, token: body.article.revealToken });
      assert.equal(folder.status, 200);
      assert.deepEqual(revealed, [notes.url, body.article.sourceUrl]);

      const forged = await server.post('/api/reveal', { url: pathToFileURL(path.join(root, '.hidden')).toString(), token: notes.token });
      assert.equal(forged.status, 403);

      const page = await (await server.post('/api/parse', { url: path.join(root, 'page.html') })).json();
      const remote = page.resources.find(item => item.url.startsWith('https:'));
      const notLocal = await server.post('/api/reveal', { url: remote.url, token: remote.token });
      assert.equal(notLocal.status, 400);
      assert.equal((await notLocal.json()).code, 'NOT_LOCAL');
      assert.equal(revealed.length, 2);
    } finally {
      await server.close();
    }

    const closedConfig = testConfig({ allowLocalFiles: false });
    const closed = await startTestServer({ config: closedConfig, reveal: async () => { throw new Error('must not run'); } });
    try {
      const url = pathToFileURL(root).toString();
      const token = createSigner({ secret: closedConfig.signingSecret, ttlMs: closedConfig.tokenTtlMs }).sign(url);
      const response = await closed.post('/api/reveal', { url, token });
      assert.equal(response.status, 403);
      assert.equal((await response.json()).code, 'LOCAL_DISABLED');
    } finally {
      await closed.close();
    }
  });
});

test('web articles do not get a reveal token', async () => {
  const html = '<html><head><title>t</title></head><body><img src="https://example.com/a.png"></body></html>';
  const server = await startTestServer({ fetch: async () => new Response(html, { headers: { 'content-type': 'text/html' } }) });
  try {
    const body = await (await server.post('/api/parse', { url: 'https://example.com/post' })).json();
    assert.equal(body.article.revealToken, undefined);
  } finally {
    await server.close();
  }
});
