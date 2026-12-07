import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function startProcess(env) {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, NODE_ENV: 'production', LOG_LEVEL: 'info', HOST: '127.0.0.1', ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  return { child, output: () => output };
}

async function waitFor(predicate, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = predicate();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('timed out waiting for condition');
}

test('starts, serves health checks and shuts down gracefully', { skip: process.platform === 'win32' && 'SIGTERM 在 Windows 上无法被捕获' }, async () => {
  const { child, output } = startProcess({ PORT: '0' });
  const url = await waitFor(() => output().match(/"url":"(http:\/\/localhost:\d+)"/)?.[1]);
  const health = await fetch(`${url.replace('localhost', '127.0.0.1')}/api/health`);
  assert.equal((await health.json()).status, 'ok');
  child.kill('SIGTERM');
  const [code] = await once(child, 'exit');
  assert.equal(code, 0);
  assert.match(output(), /"msg":"shutting down"/);
});

test('starts and answers health checks', async () => {
  const { child, output } = startProcess({ PORT: '0' });
  try {
    const url = await waitFor(() => output().match(/"url":"(http:\/\/localhost:\d+)"/)?.[1]);
    const health = await fetch(`${url.replace('localhost', '127.0.0.1')}/api/health`);
    assert.equal(health.status, 200);
    const line = JSON.parse(output().split('\n').find(entry => entry.includes('server started')));
    assert.equal(line.level, 'info');
  } finally {
    child.kill();
    await once(child, 'exit');
  }
});

test('refuses to start with invalid configuration', async () => {
  const { child, output } = startProcess({ PORT: 'not-a-port' });
  const [code] = await once(child, 'exit');
  assert.equal(code, 1);
  assert.match(output(), /启动失败：环境变量 PORT/);
});
