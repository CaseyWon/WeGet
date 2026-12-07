import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../lib/config.js';

test('uses safe defaults', () => {
  const config = loadConfig({});
  assert.equal(config.port, 4173);
  assert.equal(config.maxResourceBytes, 50 * 1024 * 1024);
  assert.equal(config.maxArchiveItems, 100);
  assert.equal(config.trustProxy, false);
  assert.equal(config.logLevel, 'info');
  assert.equal(config.signingSecret, undefined);
  assert.equal(config.strictHosts, false, 'no domain allowlist by default');
  assert.equal(config.allowPrivateNetwork, true, 'private network allowed by default');
  assert.equal(config.allowLocalFiles, true, 'local folders allowed by default');
  assert.ok(Object.isFrozen(config));
});

test('reads overrides from the environment', () => {
  const config = loadConfig({
    PORT: '8080', MAX_RESOURCE_MB: '10', TRUST_PROXY: '1', LOG_LEVEL: 'debug',
    SIGNING_SECRET: 's'.repeat(32), RATE_LIMIT_MAX: '0', NODE_ENV: 'production'
  });
  assert.equal(config.port, 8080);
  assert.equal(config.maxResourceBytes, 10 * 1024 * 1024);
  assert.equal(config.trustProxy, 1);
  assert.equal(config.logLevel, 'debug');
  assert.equal(config.rateLimitMax, 0);
  assert.equal(config.nodeEnv, 'production');
  assert.equal(loadConfig({ TRUST_PROXY: 'loopback' }).trustProxy, 'loopback');
  assert.equal(loadConfig({ TRUST_PROXY: 'true' }).trustProxy, true);
  assert.equal(loadConfig({ NODE_ENV: 'test' }).logLevel, 'silent');
  const strict = loadConfig({ STRICT_HOSTS: 'true', ALLOW_PRIVATE_NETWORK: 'false' });
  assert.equal(strict.strictHosts, true);
  assert.equal(strict.allowPrivateNetwork, false);
  assert.equal(loadConfig({ ALLOW_LOCAL_FILES: 'false' }).allowLocalFiles, false);
  assert.equal(loadConfig({ STRICT_HOSTS: '0', ALLOW_PRIVATE_NETWORK: 'yes' }).allowPrivateNetwork, true);
});

test('fails fast on invalid values', () => {
  assert.throws(() => loadConfig({ PORT: 'abc' }), /PORT/);
  assert.throws(() => loadConfig({ PORT: '70000' }), /PORT/);
  assert.throws(() => loadConfig({ MAX_RESOURCE_MB: '1.5' }), /MAX_RESOURCE_MB/);
  assert.throws(() => loadConfig({ SIGNING_SECRET: 'short' }), /SIGNING_SECRET/);
  assert.throws(() => loadConfig({ LOG_LEVEL: 'verbose' }), /LOG_LEVEL/);
  assert.throws(() => loadConfig({ STRICT_HOSTS: 'maybe' }), /STRICT_HOSTS/);
});
