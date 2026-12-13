// JobPilot's own local store (node:sqlite, built into Node). It holds ONLY data the tracker has no place for:
// login, sessions, trusted devices, audit log, interviews (date/time details), chats, notifications, execution
// evidence, the e-mail index (dedup), the verified answer bank, preference proposals and settings.
// Vacancies, applications, drafts, approvals, statuses and history stay in data/JobSearch_Tracker.xlsx
// (the single source of truth) and are never copied here.
import { DatabaseSync } from 'node:sqlite';

const SCHEMA_VERSION = 2;

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (
      id_hash TEXT PRIMARY KEY, csrf TEXT NOT NULL, created INTEGER NOT NULL, last_seen INTEGER NOT NULL,
      auth_at INTEGER NOT NULL, device_id TEXT, user_agent TEXT);
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, label TEXT, created INTEGER NOT NULL,
      last_used INTEGER, expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, action TEXT NOT NULL, detail TEXT);
    CREATE TABLE IF NOT EXISTS login_failures (at INTEGER NOT NULL);

    CREATE TABLE IF NOT EXISTS interviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT, app_id TEXT NOT NULL, round INTEGER NOT NULL DEFAULT 1,
      type TEXT NOT NULL CHECK (type IN ('phone','video','in-person')),
      starts_at TEXT NOT NULL, tz TEXT NOT NULL DEFAULT 'Europe/Rome', duration_min INTEGER NOT NULL DEFAULT 60,
      contact TEXT, meeting_url TEXT, address TEXT,
      status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','completed','cancelled','rescheduled')),
      notes TEXT, reminded_24h INTEGER NOT NULL DEFAULT 0, reminded_1h INTEGER NOT NULL DEFAULT 0,
      created INTEGER NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS chats (
      id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL, app_id TEXT, title TEXT,
      claude_session TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      role TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'done', usage TEXT);
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT UNIQUE NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL,
      text TEXT, link TEXT, at INTEGER NOT NULL, read INTEGER NOT NULL DEFAULT 0, toasted INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS executions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, item_id TEXT NOT NULL, kind TEXT NOT NULL, method TEXT NOT NULL,
      package_hash TEXT, started INTEGER NOT NULL, finished INTEGER,
      result TEXT NOT NULL DEFAULT 'running' CHECK (result IN ('running','success','failed','blocked','uncertain','manual_required')),
      evidence TEXT, error TEXT, tracker_recorded INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS mail_index (
      message_id TEXT PRIMARY KEY, entry_id TEXT, folder TEXT, direction TEXT NOT NULL, from_addr TEXT, to_addr TEXT,
      subject TEXT, received TEXT, preview TEXT, in_reply_to TEXT, app_id TEXT, match_reason TEXT,
      interaction_id TEXT, first_seen INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS answers (
      id INTEGER PRIMARY KEY AUTOINCREMENT, question TEXT NOT NULL, answer TEXT, lang TEXT NOT NULL DEFAULT 'it',
      status TEXT NOT NULL DEFAULT 'missing' CHECK (status IN ('verified','needs_review','missing')),
      source TEXT, tags TEXT, updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS proposals (
      id INTEGER PRIMARY KEY AUTOINCREMENT, target TEXT NOT NULL, path TEXT NOT NULL, old_value TEXT, new_value TEXT NOT NULL,
      evidence TEXT, status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','failed')),
      created INTEGER NOT NULL, decided INTEGER, note TEXT, UNIQUE (target, path, new_value));
    -- Scheduled sends (Mohamed, 2026-12-08): an e-mail he approved, to be sent at send_at, ONLY if it is still the exact
    -- approved text (hash) and still ready. One active schedule per draft.
    CREATE TABLE IF NOT EXISTS scheduled_sends (
      draft_id TEXT PRIMARY KEY, send_at INTEGER NOT NULL, hash TEXT NOT NULL, created INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','sending','sent','uncertain','failed','cancelled')),
      updated INTEGER, error TEXT);
  `);
  const v = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
  if (!v) db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)").run(String(SCHEMA_VERSION));
  else if (Number(v.value) < SCHEMA_VERSION) db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(String(SCHEMA_VERSION));
  return db;
}

export const getMeta = (db, key) => db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null;
export const setMeta = (db, key, value) => db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
export const audit = (db, action, detail = '') => db.prepare('INSERT INTO audit (at, action, detail) VALUES (?, ?, ?)').run(Date.now(), action, String(detail).slice(0, 500));

// Settings: one JSON document in meta, merged over defaults. Never holds passwords or tokens.
export const NOTIFICATION_TYPES = ['new_vacancy', 'app_awaiting', 'email_awaiting', 'employer_reply', 'interview', 'agent_failure', 'backup_failure', 'low_disk', 'execution'];
export const SETTING_DEFAULTS = {
  general: { start_page: 'command', min_fit_notify: 70 },
  notifications: Object.fromEntries(NOTIFICATION_TYPES.map(k => [k, { inapp: true, windows: true }])),
  outlook: { enabled: false, inbox_filter: false, sync_minutes: 10 },
};
export function getSettings(db) {
  let s = {}; try { s = JSON.parse(getMeta(db, 'settings') || '{}'); } catch { s = {}; }
  const out = {};
  for (const [k, v] of Object.entries(SETTING_DEFAULTS)) out[k] = { ...v, ...(s[k] || {}) };
  for (const k of NOTIFICATION_TYPES) out.notifications[k] = { ...SETTING_DEFAULTS.notifications[k], ...(s.notifications?.[k] || {}) };
  return out;
}
export function saveSettings(db, patch) {
  const cur = getSettings(db);
  for (const [k, v] of Object.entries(patch || {})) {
    if (!(k in SETTING_DEFAULTS) || typeof v !== 'object' || v === null) continue;
    for (const [kk, vv] of Object.entries(v)) {
      if (!(kk in SETTING_DEFAULTS[k])) continue;
      const def = SETTING_DEFAULTS[k][kk];
      if (k === 'notifications') { if (vv && typeof vv === 'object') cur[k][kk] = { inapp: vv.inapp !== false, windows: vv.windows !== false }; continue; }
      if (typeof def === 'boolean') cur[k][kk] = vv === true;
      else if (typeof def === 'number') { const n = Number(vv); if (Number.isFinite(n) && n >= 0 && n <= 1440) cur[k][kk] = n; }
      else if (typeof def === 'string') cur[k][kk] = String(vv).slice(0, 100);
    }
  }
  setMeta(db, 'settings', JSON.stringify(cur));
  return cur;
}
