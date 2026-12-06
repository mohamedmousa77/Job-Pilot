// JobPilot HTTP application (no framework: node:http only, to avoid extra dependencies).
// Security: localhost Host check (DNS rebinding), Origin check + CSRF token on every state-changing request,
// HttpOnly SameSite=Strict cookies, strict CSP, JSON-only bodies with a size limit, no secrets in logs.
import fs from 'node:fs';
import path from 'node:path';
import { openDb, audit } from './db.mjs';
import { createServices } from './services.mjs';
import * as auth from './auth.mjs';
import * as view from './tracker-view.mjs';
import { createLogger } from './log.mjs';

const MAX_BODY = 64 * 1024;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

class HttpError extends Error { constructor(status, code, message, extra = {}) { super(message); this.status = status; this.code = code; this.extra = extra; } }

export function createApp(cfg) {
  const db = openDb(cfg.dbFile);
  const logger = createLogger(cfg.logDir);
  const allowedHosts = new Set([`127.0.0.1:${cfg.port}`, `localhost:${cfg.port}`]);
  const allowedOrigins = new Set([`http://127.0.0.1:${cfg.port}`, `http://localhost:${cfg.port}`]);
  const now = () => (cfg.clock ? cfg.clock() : Date.now());

  const cookies = (req) => Object.fromEntries(String(req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(p => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
  const cookie = (name, value, { maxAge } = {}) => `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict${maxAge !== undefined ? `; Max-Age=${maxAge}` : ''}`;

  async function readJson(req) {
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'json_required', 'Content-Type must be application/json');
    let size = 0; const chunks = [];
    for await (const c of req) { size += c.length; if (size > MAX_BODY) throw new HttpError(413, 'too_large', 'Request body too large'); chunks.push(c); }
    try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); if (typeof v !== 'object' || Array.isArray(v) || v === null) throw 0; return v; }
    catch { throw new HttpError(400, 'bad_json', 'Invalid JSON body'); }
  }
  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };

  // ---------------------------------------------------------------- routes
  // auth: 'none' | 'session' ; sensitive: needs a password confirmed within cfg.sensitiveMinutes
  const routes = [];
  const route = (method, pattern, opts, handler) => routes.push({ method, pattern, keys: [...pattern.matchAll(/:(\w+)/g)].map(m => m[1]), re: new RegExp('^' + pattern.replace(/:(\w+)/g, '([A-Za-z0-9_-]+)') + '$'), ...opts, handler });

  route('GET', '/api/health', { auth: 'none' }, () => ({ ok: true, app: 'JobPilot' }));
  route('GET', '/api/auth/state', { auth: 'none' }, (ctx) => ({
    configured: auth.isConfigured(db), authenticated: !!ctx.session,
    ...(ctx.session ? { csrf: ctx.session.csrf, trusted: ctx.session.trusted, idle_minutes: Math.round(ctx.session.idle_ms / 60000) } : {}),
  }));
  route('POST', '/api/auth/login', { auth: 'none', csrf: false }, async (ctx) => {
    if (!auth.isConfigured(db)) throw new HttpError(409, 'not_configured', 'No password set yet. Run: node jobpilot\\server\\cli.mjs set-password');
    const b = await readJson(ctx.req);
    if (typeof b.password !== 'string' || b.password.length > 512) throw new HttpError(400, 'bad_input', 'password is required');
    let r;
    try { r = auth.login(db, cfg, { password: b.password, trust: b.trust === true, deviceToken: ctx.cookies.jp_d, userAgent: String(ctx.req.headers['user-agent'] || '') }, now()); }
    catch (e) { throw new HttpError(e.status || 401, e.status === 429 ? 'rate_limited' : 'wrong_password', e.message, e.retryAfterSec ? { retry_after_sec: e.retryAfterSec } : {}); }
    const set = [cookie('jp_s', r.token, r.trusted ? { maxAge: cfg.trustedDays * 86400 } : {})];
    if (r.deviceToken) set.push(cookie('jp_d', r.deviceToken, { maxAge: cfg.trustedDays * 86400 }));
    ctx.setCookies = set;
    return { ok: true, csrf: r.csrf, trusted: r.trusted };
  });
  route('POST', '/api/auth/logout', { auth: 'session' }, async (ctx) => {
    const b = await readJson(ctx.req);
    auth.logout(db, ctx.cookies.jp_s, { everywhere: b.everywhere === true });
    ctx.setCookies = [cookie('jp_s', '', { maxAge: 0 })];
    return { ok: true };
  });
  route('POST', '/api/auth/confirm', { auth: 'session' }, async (ctx) => {
    const b = await readJson(ctx.req);
    if (!auth.confirmPassword(db, ctx.session, String(b.password || ''), now())) throw new HttpError(401, 'wrong_password', 'Wrong password.');
    return { ok: true, valid_minutes: cfg.sensitiveMinutes };
  });
  route('POST', '/api/auth/password', { auth: 'session', sensitive: true }, async (ctx) => {
    const b = await readJson(ctx.req);
    try { auth.setPassword(db, String(b.new_password || '')); } catch (e) { throw new HttpError(400, 'weak_password', e.message); }
    ctx.setCookies = [cookie('jp_s', '', { maxAge: 0 }), cookie('jp_d', '', { maxAge: 0 })];
    return { ok: true, note: 'Password changed. All sessions and trusted devices were signed out.' };
  });
  route('GET', '/api/security/devices', { auth: 'session' }, (ctx) => ({ devices: auth.listDevices(db).map(d => ({ ...d, current: d.id === ctx.session.device_id })) }));
  route('POST', '/api/security/devices/:id/revoke', { auth: 'session', sensitive: true }, (ctx) => ({ ok: auth.revokeDevice(db, ctx.params.id) }));
  route('GET', '/api/security/audit', { auth: 'session' }, () => ({ events: db.prepare('SELECT at, action, detail FROM audit ORDER BY id DESC LIMIT 100').all() }));

  route('GET', '/api/applications', { auth: 'session' }, async () => ({ applications: await view.applications() }));
  route('GET', '/api/system/validation', { auth: 'session' }, () => view.validation());
  route('GET', '/api/system/backups', { auth: 'session' }, () => view.backupsInfo());
  route('GET', '/api/system/info', { auth: 'session' }, () => ({
    tracker: view.trackerInfo(), node: process.version, bind: `${cfg.host}:${cfg.port}`,
    agents: fs.readdirSync(path.join(cfg.jobsearchRoot || path.resolve(cfg.dataDir, '..', '..'), '.claude', 'agents')).filter(f => f.endsWith('.md')).map(f => f.replace(/\.md$/, '')),
    session: { idle_minutes: cfg.idleMinutes, trusted_idle_hours: cfg.trustedIdleHours, trusted_days: cfg.trustedDays },
  }));

  const svc = createServices({ db, cfg, logger, HttpError });
  svc.routes(route, readJson);

  // ---------------------------------------------------------------- static files (the Angular build)
  function serveStatic(req, res, urlPath) {
    const root = path.resolve(cfg.webDir);
    let rel;
    try { rel = decodeURIComponent(urlPath); } catch { return send(res, 400, { error: 'bad_path' }); }
    if (rel.includes('\0')) return send(res, 400, { error: 'bad_path' });
    let file = path.resolve(root, '.' + path.posix.normalize('/' + rel));
    if (file !== root && !file.startsWith(root + path.sep)) return send(res, 403, { error: 'forbidden' });
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      if (path.extname(rel)) return send(res, 404, { error: 'not_found' });
      file = path.join(root, 'index.html');  // SPA route
      if (!fs.existsSync(file)) { res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('JobPilot web build missing: run "npm run build" in jobpilot\\web'); }
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=31536000, immutable' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  }

  // ---------------------------------------------------------------- request pipeline
  async function handle(req, res) {
    const started = Date.now();
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    let status = 500;
    const done = (s) => { status = s; };
    try {
      // 1. DNS-rebinding defence: only our exact localhost host names are served.
      if (!allowedHosts.has(String(req.headers.host || '').toLowerCase())) { done(421); return send(res, 421, { error: 'host_not_allowed' }); }
      const url = new URL(req.url, `http://127.0.0.1:${cfg.port}`);
      if (!url.pathname.startsWith('/api/')) {
        if (!['GET', 'HEAD'].includes(req.method)) { done(405); return send(res, 405, { error: 'method_not_allowed' }); }
        done(200); return serveStatic(req, res, url.pathname);
      }
      const r = routes.find(x => x.method === req.method && x.re.test(url.pathname));
      if (!r) { const exists = routes.some(x => x.re.test(url.pathname)); done(exists ? 405 : 404); return send(res, exists ? 405 : 404, { error: exists ? 'method_not_allowed' : 'not_found' }); }
      const ctx = { req, res, url, cookies: cookies(req), params: {} };
      const m = url.pathname.match(r.re); r.keys.forEach((k, i) => (ctx.params[k] = m[i + 1]));
      ctx.session = auth.getSession(db, cfg, ctx.cookies.jp_s, now());
      // 2. State-changing requests: same-origin only (browsers always send Origin on POST) + CSRF token.
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        if (!allowedOrigins.has(String(req.headers.origin || ''))) throw new HttpError(403, 'origin_not_allowed', 'Cross-origin request refused');
        if (r.csrf !== false && !auth.csrfMatches(ctx.session, req.headers['x-csrf-token'])) throw new HttpError(403, 'csrf', 'Missing or invalid CSRF token');
      }
      if (r.auth === 'session' && !ctx.session) throw new HttpError(401, 'unauthenticated', 'Please sign in');
      if (r.sensitive && !auth.recentlyAuthenticated(ctx.session, cfg, now())) throw new HttpError(403, 'confirm_password', 'Confirm your password to continue');
      const body = await r.handler(ctx);
      if (body && body.__raw) { done(200); return; }
      done(200);
      send(res, 200, body, ctx.setCookies ? { 'Set-Cookie': ctx.setCookies } : {});
    } catch (e) {
      if (e instanceof HttpError) { done(e.status); send(res, e.status, { error: e.code, message: e.message, ...e.extra }, e.status === 429 && e.extra.retry_after_sec ? { 'Retry-After': String(e.extra.retry_after_sec) } : {}); }
      else if (e && Number.isInteger(e.status) && e.status >= 400 && e.status < 600) { done(e.status); send(res, e.status, { error: 'refused', message: e.message, ...(e.extra || {}) }); }
      else { done(500); logger.error(e); if (!res.headersSent) send(res, 500, { error: 'internal', message: 'Internal error (see logs\\jobpilot)' }); }
    } finally {
      logger.request(req.method, req.url, status, Date.now() - started);
    }
  }
  return { handle, db, logger, services: svc, close: () => { svc.stop(); db.close(); } };
}
