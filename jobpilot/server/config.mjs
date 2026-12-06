// JobPilot configuration. Everything stays inside the JobSearch folder (the repository root).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const JOBSEARCH_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const JOBPILOT_ROOT = path.join(JOBSEARCH_ROOT, 'jobpilot');

const DEFAULTS = {
  host: '127.0.0.1',          // localhost only; never 0.0.0.0
  port: 4780,
  idleMinutes: 30,            // untrusted device: session ends after 30 min without activity
  trustedIdleHours: 12,       // trusted device: session ends after 12 h without activity
  trustedDays: 30,            // a trusted device must log in again after 30 days
  sensitiveMinutes: 5,        // sensitive actions need a password entered within the last 5 min
  maxLoginFailures: 5,        // per 15 minutes
};

export function loadConfig(overrides = {}) {
  const dataDir = overrides.dataDir || process.env.JOBPILOT_DATA_DIR || path.join(JOBSEARCH_ROOT, 'data', 'jobpilot');
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'config.json');
  let fromFile = {};
  if (fs.existsSync(file)) fromFile = JSON.parse(fs.readFileSync(file, 'utf8'));
  const cfg = { ...DEFAULTS, ...fromFile, ...overrides, dataDir, jobsearchRoot: JOBSEARCH_ROOT };
  if (cfg.host !== '127.0.0.1') throw new Error('JobPilot may only listen on 127.0.0.1');
  cfg.dbFile = path.join(dataDir, 'jobpilot.db');
  cfg.lockFile = path.join(dataDir, 'server.lock');
  cfg.logDir = overrides.logDir || process.env.JOBPILOT_LOG_DIR || path.join(JOBSEARCH_ROOT, 'logs', 'jobpilot');
  cfg.webDir = overrides.webDir || path.join(JOBPILOT_ROOT, 'web', 'dist', 'web', 'browser');
  return cfg;
}
