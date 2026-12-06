// JobPilot Phase 1 tests. They run on a TEMPORARY copy of the tracker and a temporary data folder; real data is never touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const REAL_TRACKER = path.join(ROOT, 'data', 'JobSearch_Tracker.xlsx');
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const realBefore = sha(REAL_TRACKER);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpilot-test-'));
const TRACKER = path.join(tmp, 'tracker.xlsx');
fs.copyFileSync(REAL_TRACKER, TRACKER);
process.env.JOBSEARCH_TRACKER = TRACKER;            // must be set before the tracker modules are imported
const webDir = path.join(tmp, 'web'); fs.mkdirSync(webDir); fs.writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>JobPilot</title>');
fs.writeFileSync(path.join(tmp, 'secret.txt'), 'TOP-SECRET-FILE');

const { loadConfig } = await import('../server/config.mjs');
const { createApp } = await import('../server/app.mjs');
const auth = await import('../server/auth.mjs');
const { load } = await import('../../tools/lib/store.mjs');
const { dashboard } = await import('../../tools/lib/review-core.mjs');
const { mapApplication, COLUMNS } = await import('../server/kanban.mjs');
const { STATUS } = await import('../../tools/lib/store.mjs');

const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const PASSWORD = 'correct horse battery 42';
let clock = Date.now();
const port = await freePort();
const cfg = loadConfig({ dataDir: path.join(tmp, 'data'), logDir: path.join(tmp, 'logs'), webDir, port, clock: () => clock, noBackground: true });
const app = createApp(cfg);
const server = http.createServer((q, s) => app.handle(q, s));
await new Promise((r) => server.listen(port, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${port}`;

function req(method, p, { body, cookie, csrf, origin = ORIGIN, host = `127.0.0.1:${port}`, contentType = 'application/json', raw } = {}) {
  return new Promise((resolve, reject) => {
    const data = raw ?? (body !== undefined ? JSON.stringify(body) : undefined);
    const headers = { Host: host };
    if (origin) headers.Origin = origin;
    if (cookie) headers.Cookie = cookie;
    if (csrf) headers['X-CSRF-Token'] = csrf;
    if (data !== undefined) { headers['Content-Type'] = contentType; headers['Content-Length'] = Buffer.byteLength(data); }
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => {
      let b = ''; res.setEncoding('utf8'); res.on('data', (c) => (b += c));
      res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch { /* not json */ } resolve({ status: res.statusCode, headers: res.headers, json, text: b }); });
    });
    r.on('error', reject); if (data !== undefined) r.write(data); r.end();
  });
}
const cookieOf = (res, name) => (res.headers['set-cookie'] || []).find((c) => c.startsWith(name + '='));
const cookieValue = (res, name) => cookieOf(res, name)?.split(';')[0];
async function signIn(trust = false) {
  const r = await req('POST', '/api/auth/login', { body: { password: PASSWORD, trust } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return { cookie: [cookieValue(r, 'jp_s'), cookieValue(r, 'jp_d')].filter(Boolean).join('; '), csrf: r.json.csrf, res: r };
}

test('login is refused until a password has been set in the terminal', async () => {
  const r = await req('POST', '/api/auth/login', { body: { password: 'x' } });
  assert.equal(r.status, 409);
  auth.setPassword(app.db, PASSWORD);
});
test('passwords shorter than 10 characters are refused', () => {
  assert.throws(() => auth.setPassword(app.db, 'short'));
});
test('the password is stored only as a scrypt hash', () => {
  const stored = app.db.prepare("SELECT value FROM meta WHERE key='password'").get().value;
  assert.match(stored, /^scrypt\$/);
  assert.ok(!stored.includes(PASSWORD));
  assert.ok(!fs.readFileSync(cfg.dbFile).includes(Buffer.from(PASSWORD)));
});
test('API data requires a session', async () => {
  for (const p of ['/api/overview', '/api/applications', '/api/system/validation', '/api/system/backups']) assert.equal((await req('GET', p)).status, 401, p);
});
test('unknown Host header is refused (DNS rebinding defence)', async () => {
  assert.equal((await req('GET', '/api/health', { host: 'evil.example.com' })).status, 421);
  assert.equal((await req('GET', '/', { host: `192.168.1.10:${port}` })).status, 421);
});
test('security headers are sent', async () => {
  const r = await req('GET', '/api/health');
  assert.match(r.headers['content-security-policy'], /default-src 'self'/);
  assert.equal(r.headers['x-frame-options'], 'DENY');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
});
test('wrong password is refused and repeated failures are rate-limited', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await req('POST', '/api/auth/login', { body: { password: 'wrong-password-' + i } })).status, 401);
  const r = await req('POST', '/api/auth/login', { body: { password: PASSWORD } });
  assert.equal(r.status, 429);
  clock += 16 * 60 * 1000;   // the lock-out ends after 15 minutes
  assert.equal((await req('POST', '/api/auth/login', { body: { password: PASSWORD } })).status, 200);
});
test('session cookie is HttpOnly and SameSite=Strict; CSRF token returned', async () => {
  const { res, csrf } = await signIn();
  const c = cookieOf(res, 'jp_s');
  assert.match(c, /HttpOnly/); assert.match(c, /SameSite=Strict/); assert.doesNotMatch(c, /Max-Age/);
  assert.ok(csrf && csrf.length > 30);
});
test('state-changing requests need same Origin and the CSRF token', async () => {
  const s = await signIn();
  assert.equal((await req('POST', '/api/auth/logout', { cookie: s.cookie, csrf: s.csrf, body: {}, origin: null })).status, 403, 'no Origin');
  assert.equal((await req('POST', '/api/auth/logout', { cookie: s.cookie, csrf: s.csrf, body: {}, origin: 'http://evil.example' })).status, 403, 'foreign Origin');
  assert.equal((await req('POST', '/api/auth/logout', { cookie: s.cookie, body: {} })).status, 403, 'no CSRF');
  assert.equal((await req('POST', '/api/auth/logout', { cookie: s.cookie, csrf: 'x'.repeat(s.csrf.length), body: {} })).status, 403, 'wrong CSRF');
  assert.equal((await req('GET', '/api/overview', { cookie: s.cookie })).status, 200);
});
test('logout ends the session', async () => {
  const s = await signIn();
  assert.equal((await req('POST', '/api/auth/logout', { cookie: s.cookie, csrf: s.csrf, body: {} })).status, 200);
  assert.equal((await req('GET', '/api/overview', { cookie: s.cookie })).status, 401);
});
test('session expires after 30 minutes of inactivity', async () => {
  const s = await signIn();
  clock += 29 * 60 * 1000; assert.equal((await req('GET', '/api/overview', { cookie: s.cookie })).status, 200);
  clock += 29 * 60 * 1000; assert.equal((await req('GET', '/api/overview', { cookie: s.cookie })).status, 200, 'activity resets the timer');
  clock += 31 * 60 * 1000; assert.equal((await req('GET', '/api/overview', { cookie: s.cookie })).status, 401);
});
test('trusted device: longer inactivity window, revocable, still expires', async () => {
  const s = await signIn(true);
  assert.ok(s.cookie.includes('jp_d='));
  clock += 2 * 3600000; assert.equal((await req('GET', '/api/overview', { cookie: s.cookie })).status, 200);
  clock += 13 * 3600000; assert.equal((await req('GET', '/api/overview', { cookie: s.cookie })).status, 401, 'expires after 12 h idle');
  const s2 = await signIn(true);
  const dev = (await req('GET', '/api/security/devices', { cookie: s2.cookie })).json.devices.find((d) => d.current);
  assert.ok(dev);
  assert.equal((await req('POST', `/api/security/devices/${dev.id}/revoke`, { cookie: s2.cookie, csrf: s2.csrf, body: {} })).status, 200);
  assert.equal((await req('GET', '/api/overview', { cookie: s2.cookie })).status, 401, 'revoked device is signed out');
});
test('sensitive actions need the password confirmed within 5 minutes', async () => {
  const s = await signIn();
  clock += 6 * 60 * 1000;
  const r = await req('POST', '/api/auth/password', { cookie: s.cookie, csrf: s.csrf, body: { new_password: 'another long password 1' } });
  assert.equal(r.status, 403); assert.equal(r.json.error, 'confirm_password');
  assert.equal((await req('POST', '/api/auth/confirm', { cookie: s.cookie, csrf: s.csrf, body: { password: 'nope' } })).status, 401);
  assert.equal((await req('POST', '/api/auth/confirm', { cookie: s.cookie, csrf: s.csrf, body: { password: PASSWORD } })).status, 200);
  // still the same password afterwards: we only prove the gate opens; do not change it here
});
test('bodies: JSON only, size-limited', async () => {
  const s = await signIn();
  assert.equal((await req('POST', '/api/auth/confirm', { cookie: s.cookie, csrf: s.csrf, raw: 'password=x', contentType: 'application/x-www-form-urlencoded' })).status, 415);
  assert.equal((await req('POST', '/api/auth/confirm', { cookie: s.cookie, csrf: s.csrf, raw: JSON.stringify({ password: 'a'.repeat(70000) }) })).status, 413);
});
test('static files cannot escape the web folder', async () => {
  for (const p of ['/..%2fsecret.txt', '/%2e%2e/secret.txt', '/../secret.txt', '/..%5csecret.txt']) {
    const r = await req('GET', p);
    assert.ok(!r.text.includes('TOP-SECRET-FILE'), p);
  }
  assert.match((await req('GET', '/applications')).text, /JobPilot/, 'SPA routes serve index.html');
});
test('validation: JobPilot shows every tracker record with unchanged ids and statuses', async () => {
  const s = await signIn();
  const v = (await req('GET', '/api/system/validation', { cookie: s.cookie })).json;
  const db = await load(TRACKER);
  assert.equal(v.ok, true, JSON.stringify(v.checks.filter((c) => !c.ok)));
  assert.equal(v.counts.Applications, db.Applications.length);
  const apps = (await req('GET', '/api/applications', { cookie: s.cookie })).json.applications;
  assert.deepEqual(apps.map((a) => a.id), db.Applications.map((a) => a.app_id));
  assert.deepEqual(apps.map((a) => a.status), db.Applications.map((a) => a.status));
});
test('overview metrics come from the real tracker (same numbers as the existing dashboard)', async () => {
  const s = await signIn();
  const o = (await req('GET', '/api/overview', { cookie: s.cookie })).json;
  const d = dashboard(await load(TRACKER)).counts;
  assert.equal(o.metrics.followups_due, d.due);
  // separate figures, each the length of a record list the user can open (no misleading sums, no double counting)
  for (const [m, k] of [['vacancies_discovered', 'discovered_today'], ['vacancies_evaluated', 'evaluated_today'], ['suitable_vacancies', 'suitable'], ['ready_manual', 'ready_manual'], ['applications_awaiting_approval', 'awaiting_approval'], ['submitted_applications', 'submitted'], ['followups_awaiting_approval', 'followups_awaiting'], ['emails_sent', 'emails_sent']]) {
    assert.equal(o.metrics[m], o.funnel[k].length, m); assert.equal(new Set(o.funnel[k]).size, o.funnel[k].length, `${m} counts each record once`);
  }
  assert.equal(o.metrics.new_matching_jobs, undefined, 'the old summed counter is gone');
  assert.ok(Array.isArray(o.unavailable), 'missing information is declared, not invented');
  assert.ok(Array.isArray(o.interviews), 'upcoming interviews come from JobPilot interview records');
});
test('Kanban mapping (C7): every tracker status mapped, No response is never Rejected, only Approved maps to Approved', () => {
  for (const s of STATUS.application) assert.notEqual(mapApplication(s).column, 'unmapped', s);
  assert.equal(mapApplication('No response').column, 'submitted');
  assert.deepEqual(STATUS.application.filter((s) => mapApplication(s).column === 'approved'), ['Approved']);
  assert.equal(COLUMNS.length, 11);
});
test('logs contain no password, session token or CSRF token', async () => {
  const s = await signIn();
  await req('GET', `/api/overview?token=${s.csrf}`, { cookie: s.cookie });
  const logs = fs.readdirSync(cfg.logDir).map((f) => fs.readFileSync(path.join(cfg.logDir, f), 'utf8')).join('\n');
  assert.ok(logs.length > 0);
  assert.ok(!logs.includes(PASSWORD)); assert.ok(!logs.includes(s.csrf)); assert.ok(!logs.includes(s.cookie.split('=')[1]));
});
test('Phase 1 never writes to the tracker', () => {
  assert.equal(sha(REAL_TRACKER), realBefore, 'real tracker unchanged');
});

test('server process binds to 127.0.0.1 only and refuses a second instance', async () => {
  const dataDir = path.join(tmp, 'proc'); fs.mkdirSync(dataDir);
  const p2 = await freePort();
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ port: p2 }));
  const env = { ...process.env, JOBPILOT_DATA_DIR: dataDir, JOBPILOT_LOG_DIR: path.join(tmp, 'proclogs') };
  const main = path.join(HERE, '..', 'server', 'main.mjs');
  const child = spawn(process.execPath, [main], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((res, rej) => { child.stdout.on('data', (d) => /running at/.test(d) && res()); child.on('exit', (c) => rej(new Error('exited ' + c))); setTimeout(() => rej(new Error('timeout')), 10000); });
  try {
    const lan = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
    for (const ip of lan) {
      const ok = await new Promise((res) => { const s = net.connect(p2, ip); s.on('connect', () => { s.destroy(); res(true); }); s.on('error', () => res(false)); setTimeout(() => { s.destroy(); res(false); }, 2000); });
      assert.equal(ok, false, `reachable on ${ip}`);
    }
    const second = spawn(process.execPath, [main], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const code = await new Promise((res) => second.on('exit', res));
    assert.equal(code, 3, 'second instance must exit with code 3');
  } finally { child.kill(); }
});

test.after(() => { server.close(); app.close(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* sqlite file may still be closing */ } });
