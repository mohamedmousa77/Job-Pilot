// Password (scrypt), sessions, trusted devices, login rate limiting.
// Tokens are random 256-bit values; only their SHA-256 is stored. The password itself is never stored.
import crypto from 'node:crypto';
import { getMeta, setMeta, audit } from './db.mjs';

const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
export const MIN_PASSWORD_LENGTH = 10;
const tokenHash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw).normalize('NFC'), salt, 64, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}
export function verifyPassword(pw, stored) {
  if (!stored) return false;
  const [alg, N, r, p, salt, hash] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(hash, 'base64');
  const got = crypto.scryptSync(String(pw).normalize('NFC'), Buffer.from(salt, 'base64'), expected.length, { N: +N, r: +r, p: +p, maxmem: SCRYPT.maxmem });
  return crypto.timingSafeEqual(expected, got);
}
export const isConfigured = (db) => !!getMeta(db, 'password');

export function setPassword(db, pw) {
  if (typeof pw !== 'string' || pw.length < MIN_PASSWORD_LENGTH) throw new Error(`The password must have at least ${MIN_PASSWORD_LENGTH} characters.`);
  setMeta(db, 'password', hashPassword(pw));
  // a new password ends every session and forgets every trusted device
  db.exec('DELETE FROM sessions; UPDATE devices SET revoked = 1;');
  audit(db, 'password-set');
}

export function loginAllowed(db, cfg, now = Date.now()) {
  const since = now - 15 * 60 * 1000;
  db.prepare('DELETE FROM login_failures WHERE at < ?').run(since);
  const rows = db.prepare('SELECT at FROM login_failures ORDER BY at').all();
  if (rows.length < cfg.maxLoginFailures) return { ok: true };
  return { ok: false, retryAfterSec: Math.ceil((rows[0].at + 15 * 60 * 1000 - now) / 1000) };
}

// Returns { session token, csrf, device token? } or throws.
export function login(db, cfg, { password, trust = false, deviceToken = null, userAgent = '' }, now = Date.now()) {
  const allowed = loginAllowed(db, cfg, now);
  if (!allowed.ok) { audit(db, 'login-blocked'); const e = new Error('Too many failed attempts. Try again later.'); e.status = 429; e.retryAfterSec = allowed.retryAfterSec; throw e; }
  if (!verifyPassword(password, getMeta(db, 'password'))) {
    db.prepare('INSERT INTO login_failures (at) VALUES (?)').run(now);
    audit(db, 'login-failed');
    const e = new Error('Wrong password.'); e.status = 401; throw e;
  }
  db.exec('DELETE FROM login_failures');
  let deviceId = null, newDeviceToken = null;
  if (trust) {
    const existing = deviceToken && validDevice(db, deviceToken, now);
    if (existing) deviceId = existing.id;
    else {
      newDeviceToken = newToken(); deviceId = crypto.randomUUID();
      db.prepare('INSERT INTO devices (id, token_hash, label, created, last_used, expires) VALUES (?, ?, ?, ?, ?, ?)')
        .run(deviceId, tokenHash(newDeviceToken), describeAgent(userAgent), now, now, now + cfg.trustedDays * 86400000);
      audit(db, 'device-trusted', deviceId);
    }
  }
  const token = newToken(); const csrf = newToken();
  db.prepare('INSERT INTO sessions (id_hash, csrf, created, last_seen, auth_at, device_id, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(tokenHash(token), csrf, now, now, now, deviceId, describeAgent(userAgent));
  audit(db, 'login', deviceId ? 'trusted device' : 'this browser session');
  return { token, csrf, deviceToken: newDeviceToken, trusted: !!deviceId };
}

function validDevice(db, deviceToken, now) {
  const d = db.prepare('SELECT * FROM devices WHERE token_hash = ?').get(tokenHash(deviceToken));
  return d && !d.revoked && d.expires > now ? d : null;
}

// Session lookup with inactivity expiry. Returns the session row (plus `trusted`) or null.
export function getSession(db, cfg, token, now = Date.now()) {
  if (!token) return null;
  const s = db.prepare('SELECT * FROM sessions WHERE id_hash = ?').get(tokenHash(token));
  if (!s) return null;
  let trusted = false;
  if (s.device_id) {
    const d = db.prepare('SELECT * FROM devices WHERE id = ?').get(s.device_id);
    trusted = !!(d && !d.revoked && d.expires > now);
    if (!trusted) { db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(s.id_hash); return null; }
  }
  const idleMs = trusted ? cfg.trustedIdleHours * 3600000 : cfg.idleMinutes * 60000;
  if (now - s.last_seen > idleMs) { db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(s.id_hash); audit(db, 'session-expired'); return null; }
  db.prepare('UPDATE sessions SET last_seen = ? WHERE id_hash = ?').run(now, s.id_hash);
  if (s.device_id) db.prepare('UPDATE devices SET last_used = ? WHERE id = ?').run(now, s.device_id);
  return { ...s, trusted, idle_ms: idleMs };
}
export const recentlyAuthenticated = (s, cfg, now = Date.now()) => !!s && now - s.auth_at <= cfg.sensitiveMinutes * 60000;

export function confirmPassword(db, s, password, now = Date.now()) {
  if (!verifyPassword(password, getMeta(db, 'password'))) { audit(db, 'confirm-failed'); return false; }
  db.prepare('UPDATE sessions SET auth_at = ? WHERE id_hash = ?').run(now, s.id_hash);
  return true;
}
export function logout(db, token, { everywhere = false } = {}) {
  if (everywhere) { db.exec('DELETE FROM sessions'); audit(db, 'logout-everywhere'); return; }
  if (token) db.prepare('DELETE FROM sessions WHERE id_hash = ?').run(tokenHash(token));
  audit(db, 'logout');
}
export const listDevices = (db) => db.prepare('SELECT id, label, created, last_used, expires, revoked FROM devices ORDER BY created DESC').all();
export function revokeDevice(db, id) {
  const r = db.prepare('UPDATE devices SET revoked = 1 WHERE id = ?').run(id);
  db.prepare('DELETE FROM sessions WHERE device_id = ?').run(id);
  audit(db, 'device-revoked', id);
  return r.changes > 0;
}
export const csrfMatches = (s, header) => {
  if (!s || typeof header !== 'string' || header.length !== s.csrf.length) return false;
  return crypto.timingSafeEqual(Buffer.from(header), Buffer.from(s.csrf));
};
function describeAgent(ua = '') {
  const b = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
  return `${b}${os ? ' on ' + os : ''}`;
}
