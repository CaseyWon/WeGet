import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './lib/app.js';
import { loadConfig } from './lib/config.js';
import { createLogger } from './lib/logger.js';
import { isArticleHost, isResourceHost } from './lib/security.js';

/** 启动 HTTP 服务，并在收到 SIGINT / SIGTERM 时优雅退出：停止接收新连接，等待进行中的请求完成。 */
export function startServer({ config = loadConfig(), fetch, logger } = {}) {
  const log = logger ?? createLogger({ level: config.logLevel });
  const app = createApp({ config, fetch, logger: log });
  const server = app.listen(config.port, config.host, () => {
    const { port } = server.address();
    log.info('server started', { url: `http://localhost:${port}`, env: config.nodeEnv });
    if (config.nodeEnv !== 'production' && log.level !== 'silent') console.log(`WeGet 已启动：http://localhost:${port}`);
  });
  server.requestTimeout = 0; // ZIP 下载可能很久，由各请求自己的上游超时控制
  server.headersTimeout = 30_000;
  server.keepAliveTimeout = 5_000;

  let closing = false;
  const shutdown = signal => {
    if (closing) return;
    closing = true;
    log.info('shutting down', { signal });
    const force = setTimeout(() => {
      log.warn('forced shutdown after timeout', { timeoutMs: config.shutdownTimeoutMs });
      server.closeAllConnections();
      process.exit(1);
    }, config.shutdownTimeoutMs);
    force.unref();
    server.close(error => {
      clearTimeout(force);
      if (error) log.error('shutdown failed', { err: error });
      process.exit(error ? 1 : 0);
    });
    server.closeIdleConnections();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  return server;
}

const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const isMain = Boolean(process.argv[1]) && samePath(path.resolve(process.argv[1]), fileURLToPath(import.meta.url));
if (isMain) {
  try {
    const server = startServer();
    server.on('error', error => {
      console.error(error.code === 'EADDRINUSE' ? `端口 ${error.port} 已被占用，请设置 PORT 环境变量后重试` : error);
      process.exit(1);
    });
  } catch (error) {
    console.error(`启动失败：${error.message}`);
    process.exit(1);
  }
}

export { createApp, isArticleHost, isResourceHost };
