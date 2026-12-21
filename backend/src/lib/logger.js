/**
 * Structured JSON logger (one line per event). CloudWatch, Cloud Logging and
 * any log shipper parse it without configuration. No dependency.
 * Phone numbers and tokens must never be logged raw: use maskPhone().
 */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

export function createLogger(level = 'info', base = {}) {
  const min = LEVELS[level] ?? LEVELS.info;
  const write = (lvl, msg, fields) => {
    if (LEVELS[lvl] < min) return;
    const line = { level: lvl, time: new Date().toISOString(), msg, ...base, ...fields };
    if (fields?.err instanceof Error) {
      line.err = { message: fields.err.message, code: fields.err.code, stack: lvl === 'error' ? fields.err.stack : undefined };
    }
    (lvl === 'error' || lvl === 'warn' ? process.stderr : process.stdout).write(JSON.stringify(line) + '\n');
  };
  return {
    debug: (msg, f) => write('debug', msg, f),
    info: (msg, f) => write('info', msg, f),
    warn: (msg, f) => write('warn', msg, f),
    error: (msg, f) => write('error', msg, f),
    child: (fields) => createLogger(level, { ...base, ...fields })
  };
}

export const maskPhone = (p) => (p ? String(p).replace(/\d(?=\d{3})/g, '•') : p);
