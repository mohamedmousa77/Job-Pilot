// Request/error log in logs/jobpilot/. Never logs headers, cookies, bodies or query strings;
// a redaction pass removes anything that looks like a secret from error messages.
import fs from 'node:fs';
import path from 'node:path';

const SECRET = [/(jp_[sd]=)[^;\s]+/gi, /("?(?:password|new_password|token|csrf|authorization|cookie)"?\s*[:=]\s*)("[^"]*"|[^\s,;]+)/gi, /\b[A-Za-z0-9_-]{40,}\b/g];
export const redact = (s) => SECRET.reduce((t, re) => t.replace(re, (m, a) => (a !== undefined && typeof a === 'string' && m.startsWith(a) ? `${a}[redacted]` : '[redacted]')), String(s));

export function createLogger(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = () => path.join(dir, `server-${new Date().toISOString().slice(0, 10)}.log`);
  const write = (line) => { try { fs.appendFileSync(file(), `${new Date().toISOString()} ${redact(line)}\n`); } catch { /* logging must never break a request */ } };
  return {
    file,
    request: (method, url, status, ms) => write(`${method} ${String(url).split('?')[0]} ${status} ${ms}ms`),
    info: (msg) => write(`INFO ${msg}`),
    error: (e) => write(`ERROR ${e?.stack || e}`),
  };
}
