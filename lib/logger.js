const LEVELS = { silent: 0, error: 1, warn: 2, info: 3, debug: 4 };

function serializeError(error) {
  if (!(error instanceof Error)) return error;
  return {
    name: error.name,
    message: error.message,
    code: error.code,
    stack: error.stack,
    cause: error.cause ? serializeError(error.cause) : undefined
  };
}

/** 极简结构化日志：每行一个 JSON，便于被日志平台采集。 */
export function createLogger({ level = 'info', stream = process.stdout, base = {} } = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;
  const write = (name, msg, fields = {}) => {
    if (LEVELS[name] > threshold) return;
    const entry = { time: new Date().toISOString(), level: name, msg, ...base };
    for (const [key, value] of Object.entries(fields)) entry[key] = key === 'err' ? serializeError(value) : value;
    stream.write(`${JSON.stringify(entry)}\n`);
  };
  return {
    level,
    error: (msg, fields) => write('error', msg, fields),
    warn: (msg, fields) => write('warn', msg, fields),
    info: (msg, fields) => write('info', msg, fields),
    debug: (msg, fields) => write('debug', msg, fields),
    child: fields => createLogger({ level, stream, base: { ...base, ...fields } })
  };
}
