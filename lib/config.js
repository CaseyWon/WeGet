const MB = 1024 * 1024;

function readInt(env, name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`环境变量 ${name} 必须是 ${min}–${max} 之间的整数，当前值：${raw}`);
  }
  return value;
}

function readBool(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (/^(1|true|yes|on)$/i.test(raw)) return true;
  if (/^(0|false|no|off)$/i.test(raw)) return false;
  throw new Error(`环境变量 ${name} 必须是 true 或 false，当前值：${raw}`);
}

function readTrustProxy(raw) {
  if (raw === undefined || raw === '' || raw === 'false') return false;
  if (raw === 'true') return true;
  if (/^\d+$/.test(raw)) return Number(raw);
  return raw;
}

/**
 * 从环境变量读取配置。所有配置都有安全的默认值，非法值会在启动时直接报错，
 * 而不是在运行中静默回退。完整说明见 .env.example。
 */
export function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV || 'development';
  const signingSecret = env.SIGNING_SECRET || '';
  if (signingSecret && signingSecret.length < 32) {
    throw new Error('环境变量 SIGNING_SECRET 至少需要 32 个字符');
  }
  const logLevel = env.LOG_LEVEL || (nodeEnv === 'test' ? 'silent' : 'info');
  if (!['silent', 'error', 'warn', 'info', 'debug'].includes(logLevel)) {
    throw new Error(`环境变量 LOG_LEVEL 不支持：${logLevel}`);
  }

  return Object.freeze({
    nodeEnv,
    host: env.HOST || '0.0.0.0',
    port: readInt(env, 'PORT', 4173, { min: 0, max: 65535 }),
    trustProxy: readTrustProxy(env.TRUST_PROXY),
    logLevel,
    signingSecret: signingSecret || undefined,
    tokenTtlMs: readInt(env, 'TOKEN_TTL_SECONDS', 6 * 60 * 60, { min: 60 }) * 1000,
    maxArticleBytes: readInt(env, 'MAX_ARTICLE_MB', 8, { min: 1, max: 64 }) * MB,
    maxResourceBytes: readInt(env, 'MAX_RESOURCE_MB', 50, { min: 1, max: 2048 }) * MB,
    maxArchiveBytes: readInt(env, 'MAX_ARCHIVE_MB', 1024, { min: 1, max: 16384 }) * MB,
    maxArchiveItems: readInt(env, 'MAX_ARCHIVE_ITEMS', 100, { min: 1, max: 1000 }),
    articleTimeoutMs: readInt(env, 'ARTICLE_TIMEOUT_MS', 45_000, { min: 1000 }),
    resourceTimeoutMs: readInt(env, 'RESOURCE_TIMEOUT_MS', 20_000, { min: 1000 }),
    resourceBodyTimeoutMs: readInt(env, 'RESOURCE_BODY_TIMEOUT_MS', 10 * 60_000, { min: 1000 }),
    rateLimitWindowMs: readInt(env, 'RATE_LIMIT_WINDOW_MS', 60_000, { min: 1000 }),
    rateLimitMax: readInt(env, 'RATE_LIMIT_MAX', 30, { min: 0 }),
    shutdownTimeoutMs: readInt(env, 'SHUTDOWN_TIMEOUT_MS', 10_000, { min: 0 }),
    strictHosts: readBool(env, 'STRICT_HOSTS', false),
    allowPrivateNetwork: readBool(env, 'ALLOW_PRIVATE_NETWORK', true),
    allowLocalFiles: readBool(env, 'ALLOW_LOCAL_FILES', true)
  });
}
