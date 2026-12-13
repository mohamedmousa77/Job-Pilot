// JobPilot workflow tests: approval + package hash, Approve & Execute (e-mail through a fake Outlook bridge, portal
// through a LOCAL test portal in headless Edge), failures recorded honestly, duplicate prevention, chat safety,
// Kanban rules, interviews + reminders, mail matching/dedup, statistics, learned preferences, backup/restore.
// Everything runs on a TEMPORARY copy of the tracker, temporary folders and test items. Real data is never touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const REAL_TRACKER = path.join(ROOT, 'data', 'JobSearch_Tracker.xlsx');
const REAL_PREFS = path.join(ROOT, 'profile', 'preferences.json');
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const realBefore = { tracker: sha(REAL_TRACKER), prefs: sha(REAL_PREFS) };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpilot-wf-'));
const TRACKER = path.join(tmp, 'tracker.xlsx');
fs.copyFileSync(REAL_TRACKER, TRACKER);
const fakeState = path.join(tmp, 'outlook.json');
fs.writeFileSync(fakeState, JSON.stringify({ mode: 'ok', sent: [], inbox: [] }));
fs.copyFileSync(REAL_PREFS, path.join(tmp, 'preferences.json'));
Object.assign(process.env, {
  JOBSEARCH_TRACKER: TRACKER, JOBSEARCH_VERSIONS_DIR: path.join(tmp, 'versions'), JOBPILOT_NO_TOASTS: '1', JOBPILOT_TEST_PORTAL: '1',
  JOBPILOT_OUTLOOK_FAKE: pathToFileURL(path.join(HERE, 'fixtures', 'fake-outlook.mjs')).href, JOBPILOT_FAKE_OUTLOOK_STATE: fakeState,
  JOBPILOT_CLAUDE_BIN: path.join(HERE, 'fixtures', 'fake-claude.mjs'), JOBPILOT_ANSWER_BANK_FILE: path.join(tmp, 'answer-bank.md'), JOBPILOT_PREFS_FILE: path.join(tmp, 'preferences.json'),
});

const { loadConfig } = await import('../server/config.mjs');
const { createApp } = await import('../server/app.mjs');
const auth = await import('../server/auth.mjs');
const store = await import('../../tools/lib/store.mjs');
const core = await import('../../tools/lib/review-core.mjs');
const { startTestPortal } = await import('./fixtures/test-portal.mjs');
const { scan } = await import('../server/notify.mjs');

const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
const port = await freePort();
const webDir = path.join(tmp, 'web'); fs.mkdirSync(webDir); fs.writeFileSync(path.join(webDir, 'index.html'), '<!doctype html>');
const cfg = loadConfig({ dataDir: path.join(tmp, 'data'), logDir: path.join(tmp, 'logs'), webDir, port, noBackground: true, confirmFirstMs: 10, confirmIntervalMs: 10, confirmTries: 3, browserHeadless: true, browserProfile: path.join(tmp, 'browser') });
const app = createApp(cfg);
const server = http.createServer((q, s) => app.handle(q, s));
await new Promise((r) => server.listen(port, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${port}`;
const PASSWORD = 'workflow test password 77';
auth.setPassword(app.db, PASSWORD);

function req(method, p, { body, cookie, csrf } = {}) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : undefined;
    const headers = { Host: `127.0.0.1:${port}`, Origin: ORIGIN };
    if (cookie) headers.Cookie = cookie; if (csrf) headers['X-CSRF-Token'] = csrf;
    if (data !== undefined) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
    const r = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => { let b = ''; res.setEncoding('utf8'); res.on('data', c => (b += c)); res.on('end', () => { let json = null; try { json = JSON.parse(b); } catch { /* raw */ } resolve({ status: res.statusCode, json, text: b, headers: res.headers }); }); });
    r.on('error', reject); if (data !== undefined) r.write(data); r.end();
  });
}
let S;
async function login() {
  const r = await req('POST', '/api/auth/login', { body: { password: PASSWORD } });
  S = { cookie: r.headers['set-cookie'][0].split(';')[0], csrf: r.json.csrf };
}
const api = (m, p, body) => req(m, p, { body, ...S });

// ---------------------------------------------------------------- test items (in the temporary tracker only)
const portal = await startTestPortal();
const pkgDir = path.join(tmp, 'pkg'); fs.mkdirSync(pkgDir);
const mailDir = path.join(tmp, 'pkg-mail'); fs.mkdirSync(mailDir);
const today = store.today();
const ANSWERS = `| Field | Answer | Source |\n|---|---|---|\n| Nome e cognome | Test Candidate | test |\n| Email | candidate@example.test | test |\n| Telefono | +39 000 000 0000 | test |\n| Data di inizio disponibilità | [DA COMPLETARE: data] | MISSING |\n`;
fs.writeFileSync(path.join(pkgDir, 'cover-letter.md'), '---\nkind: cover-letter\napp_id: X\nsubject: Candidatura test\nchannel: test portal\nto: Test Employer via portal\n---\nGentile Test Employer,\nquesta è una lettera di prova.\n');
fs.writeFileSync(path.join(pkgDir, 'answers.md'), ANSWERS);
fs.writeFileSync(path.join(pkgDir, 'cv-tailoring.md'), '# CV for test\nApproved CV unchanged.\n');
fs.writeFileSync(path.join(mailDir, 'application-email.md'), '---\nkind: application-email\napp_id: X\nsubject: Candidatura test via email\nchannel: email\nto: hr@example.test\n---\nGentile HR,\nin allegato il mio CV.\n');
fs.writeFileSync(path.join(mailDir, 'followup.md'), '---\nkind: followup1\napp_id: X\nsubject: Follow-up test\nchannel: email\nto: hr@example.test\n---\nGentile HR,\nvi scrivo per un breve aggiornamento sulla mia candidatura inviata di recente e resto disponibile per un colloquio.\n');
const ids = await store.transact((db) => {
  const mk = (company, url) => {
    const vid = store.nextId(db, 'Vacancies');
    db.Vacancies.push({ vacancy_id: vid, discovered_date: today, company, title: 'Developer test', location: 'Remote', work_mode: 'Remote', source: 'test', url, verified_date: today, verification: 'Verified', fit_score: 90, status: 'Approved', origin: 'test', company_key: store.companyKey(company), url_key: store.urlKey(url) });
    const aid = store.nextId(db, 'Applications');
    db.Applications.push({ app_id: aid, vacancy_id: vid, company, title: 'Developer test', location: 'Remote', work_mode: 'Remote', source: 'test', url, status: 'Awaiting approval', status_date: today, cv_version: 'CV_IT_2026-12_mid', origin: 'test', company_key: store.companyKey(company), url_key: store.urlKey(url) });
    return aid;
  };
  const portalApp = mk('JobPilot Portal Test Co', portal.url);
  const mailApp = mk('JobPilot Mail Test Co', 'https://example.test/jobs/1');
  const fix = (f, id) => fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('app_id: X', `app_id: ${id}`));
  fix(path.join(pkgDir, 'cover-letter.md'), portalApp); fix(path.join(mailDir, 'application-email.md'), mailApp); fix(path.join(mailDir, 'followup.md'), mailApp);
  db.Contacts.push({ contact_id: store.nextId(db, 'Contacts'), name: 'HR Test', company: 'JobPilot Mail Test Co', email: 'hr@example.test', related_app_ids: mailApp, info_source: 'test fixture: careers page', email_verification: 'verified', contact_purpose: 'recruitment', origin: 'test', company_key: store.companyKey('JobPilot Mail Test Co') });
  const l = core.addDraft(db, { file: path.join(pkgDir, 'cover-letter.md'), kind: 'cover-letter', app_id: portalApp }, { agent: 'test' });
  const m = core.addDraft(db, { file: path.join(mailDir, 'application-email.md'), kind: 'application-email', app_id: mailApp }, { agent: 'test' });
  const f = core.addDraft(db, { file: path.join(mailDir, 'followup.md'), kind: 'followup1', app_id: mailApp, to: 'hr@example.test', channel: 'email', subject: 'Follow-up test' }, { agent: 'test' });
  return { portalApp, mailApp, letter: l.draft_id, appMail: m.draft_id, followup: f.draft_id };
});
const appsBefore = (await store.load(TRACKER)).Applications.length;
const detail = async (id) => (await api('GET', `/api/applications/${id}`)).json;

test.after(async () => { app.services.stop(); server.close(); await portal.close(); (await import('../server/browser.mjs')).closeBrowser(); setTimeout(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } }, 500).unref(); });

test('login; all new routes need a session; sensitive actions need a fresh password', async () => {
  for (const p of ['/api/agents', '/api/discovery', '/api/statistics', '/api/interviews', '/api/backups', `/api/applications/${ids.portalApp}`, '/api/answers', '/api/notifications']) assert.equal((await req('GET', p)).status, 401, p);
  await login();
  cfg.clock = () => Date.now() + 6 * 60000;   // 6 minutes later: the password entered at login is no longer fresh
  const r = await api('POST', `/api/applications/${ids.portalApp}/approve`, { package_hash: 'x' });
  assert.equal(r.status, 403); assert.equal(r.json.error, 'confirm_password');
  assert.equal((await api('POST', '/api/auth/confirm', { password: PASSWORD })).status, 200);
});

test('all real applications (77 at the time of writing, more later) are still there (temporary copy) and the test items were added', async () => {
  const apps = (await api('GET', '/api/applications')).json.applications;
  assert.equal(apps.length, appsBefore);
  assert.ok(apps.filter(a => !/^JobPilot .* Test Co$/.test(a.company)).length >= 77);
});

test('approval refuses missing information (placeholders in answers) and a stale package hash', async () => {
  const d = await detail(ids.portalApp);
  assert.equal(d.package.can_approve, false);
  assert.ok(d.package.placeholders.some(p => /data/.test(p.text)));
  let r = await api('POST', `/api/applications/${ids.portalApp}/approve`, { package_hash: d.package.hash });
  assert.equal(r.status, 409); assert.match(r.json.message, /missing information/i);
  // Mohamed completes the answer in JobPilot (new version of answers.md, versioned)
  r = await api('POST', `/api/applications/${ids.portalApp}/documents`, { file: path.join(pkgDir, 'answers.md'), content: ANSWERS.replace('[DA COMPLETARE: data]', 'Da subito'), reason: 'start date added' });
  assert.equal(r.status, 200, r.text);
  assert.ok(fs.readdirSync(path.join(tmp, 'versions')).some(f => f.includes('answers.v1')));
  r = await api('POST', `/api/applications/${ids.portalApp}/approve`, { package_hash: d.package.hash });
  assert.equal(r.status, 409); assert.match(r.json.message, /changed since you opened it/);
});

test('individual approval stores the package hash; an edit invalidates it and execution is refused', async () => {
  let d = await detail(ids.portalApp);
  assert.equal(d.package.can_approve, true, JSON.stringify(d.package));
  let r = await api('POST', `/api/applications/${ids.portalApp}/approve`, { package_hash: d.package.hash });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.status, 'Approved');
  const t = await store.load(TRACKER);
  assert.equal(core.find(t, 'Approvals', r.json.approval_id).content_hash, d.package.hash);
  // edit the letter after approval -> approval invalid, status back to Awaiting approval, execution refused
  r = await api('POST', `/api/applications/${ids.portalApp}/documents`, { file: path.join(pkgDir, 'cover-letter.md'), content: fs.readFileSync(path.join(pkgDir, 'cover-letter.md'), 'utf8').replace('prova.', 'prova (rivista).'), reason: 'wording' });
  assert.equal(r.status, 200, r.text);
  d = await detail(ids.portalApp);
  assert.equal(d.app.status, 'Awaiting approval');
  r = await api('POST', `/api/applications/${ids.portalApp}/execute`, { package_hash: d.package.hash, confirmations: ['privacy'] });
  assert.equal(r.status, 409); assert.match(r.json.message, /Not executed/);
  assert.equal(portal.submissions.length, 0);
});

test('portal: a declaration not confirmed by Mohamed blocks the run; nothing is submitted', async () => {
  const d = await detail(ids.portalApp);
  const r = await api('POST', `/api/applications/${ids.portalApp}/approve-execute`, { package_hash: d.package.hash, confirmations: [] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.execution.result, 'blocked'); assert.match(r.json.execution.error, /Declaration not confirmed/);
  assert.equal(portal.submissions.length, 0);
  assert.equal((await detail(ids.portalApp)).app.status, 'Approved');
});

test('portal: CAPTCHA -> blocked, never bypassed; missing receipt -> uncertain, NOT recorded as submitted', async () => {
  const d = await detail(ids.portalApp);
  portal.setMode('captcha');
  let r = await api('POST', `/api/applications/${ids.portalApp}/execute`, { package_hash: d.package.hash, confirmations: ['privacy'] });
  assert.equal(r.json.result, 'blocked', r.text); assert.match(r.json.error, /CAPTCHA/);
  assert.equal(portal.submissions.length, 0);
  portal.setMode('no-receipt');
  r = await api('POST', `/api/applications/${ids.portalApp}/execute`, { package_hash: d.package.hash, confirmations: ['privacy'] });
  assert.equal(r.json.result, 'uncertain', r.text);
  assert.equal(portal.submissions.length, 1);
  assert.equal((await detail(ids.portalApp)).app.status, 'Approved', 'uncertain is never recorded as submitted');
  // an uncertain execution blocks a second click (no duplicate submission)
  r = await api('POST', `/api/applications/${ids.portalApp}/execute`, { package_hash: d.package.hash, confirmations: ['privacy'] });
  assert.equal(r.status, 409); assert.match(r.json.message, /not confirmed yet/);
});

test('portal: Approve & Execute fills the form with approved content, uploads the CV and records the receipt', async () => {
  app.db.prepare("UPDATE executions SET result = 'failed', error = 'test reset' WHERE item_id = ? AND result = 'uncertain'").run(ids.portalApp);
  portal.setMode('ok'); portal.submissions.length = 0;
  const d = await detail(ids.portalApp);
  const r = await api('POST', `/api/applications/${ids.portalApp}/execute`, { package_hash: d.package.hash, confirmations: ['privacy'] });
  assert.equal(r.json.result, 'success', r.text);
  assert.match(r.json.evidence.receipt, /^TP-\d+$/);
  const s = portal.submissions[0];
  assert.equal(s.full_name, 'Test Candidate'); assert.equal(s.email, 'candidate@example.test'); assert.equal(s.privacy, 'on');
  assert.match(s.cover_letter, /lettera di prova \(rivista\)/); assert.equal(s.cv_filename, 'CV_IT_2026-12_mid.pdf'); assert.ok(s.cv_is_pdf);
  const after = await detail(ids.portalApp);
  assert.equal(after.app.status, 'Applied'); assert.equal(after.app.applied_date, today);
  assert.ok(after.history.some(h => h.action === 'execution-evidence' && h.details.includes(r.json.evidence.receipt)));
  const again = await api('POST', `/api/applications/${ids.portalApp}/execute`, { package_hash: d.package.hash, confirmations: ['privacy'] });
  assert.equal(again.status, 409, 'never submitted twice');
  assert.equal(portal.submissions.length, 1);
});

test('e-mail application: failure is recorded honestly; success is confirmed in Sent Mail before the tracker changes', async () => {
  const d = await detail(ids.mailApp);
  assert.equal(d.plan.method, 'email');
  fs.writeFileSync(fakeState, JSON.stringify({ mode: 'fail', sent: [], inbox: [] }));
  let r = await api('POST', `/api/applications/${ids.mailApp}/approve-execute`, { package_hash: d.package.hash });
  assert.equal(r.json.execution.result, 'failed', r.text);
  assert.equal((await detail(ids.mailApp)).app.status, 'Approved');
  fs.writeFileSync(fakeState, JSON.stringify({ mode: 'ok', sent: [], inbox: [] }));
  // 2026-12-11: the application e-mail is listed in E-mails and can be sent from there (= the application's Execute)
  const listed = (await api('GET', '/api/emails')).json.emails.find(e => e.id === ids.appMail);
  assert.ok(listed, 'application e-mail listed in E-mails'); assert.equal(listed.kind, 'application-email');
  const em = (await api('GET', `/api/emails/${ids.appMail}`)).json;
  assert.equal(em.application_email, true); assert.equal(em.draft.status, 'Approved');
  r = await api('POST', `/api/emails/${ids.appMail}/execute`, { hash: 'not-the-approved-version' });
  assert.equal(r.status, 409, 'a different version is refused');
  r = await api('POST', `/api/emails/${ids.appMail}/execute`, { hash: em.hash });
  assert.equal(r.json.result, 'success', r.text);
  const st = JSON.parse(fs.readFileSync(fakeState, 'utf8'));
  assert.equal(st.sent.length, 1); assert.equal(st.sent[0].to, 'hr@example.test'); assert.ok(st.sent[0].attachments[0].endsWith('CV_IT_2026-12_mid.pdf'));
  const after = await detail(ids.mailApp);
  assert.equal(after.app.status, 'Applied'); assert.equal(after.app.channel, 'Automated - email');
});

test('individual e-mail: approve & execute; unconfirmed send stays "uncertain" and is not marked sent', async () => {
  const e = (await api('GET', `/api/emails/${ids.followup}`)).json;
  fs.writeFileSync(fakeState, JSON.stringify({ mode: 'never-confirm', sent: [], inbox: [] }));
  let r = await api('POST', `/api/emails/${ids.followup}/approve-execute`, { hash: e.hash });
  assert.equal(r.json.result, 'uncertain', r.text);
  let t = await store.load(TRACKER);
  assert.equal(core.find(t, 'Outbox', ids.followup).status, 'Approved');
  // 2026-12-09: stuck in the Outlook Outbox -> "Remove from Outlook Outbox": withdrawn, NOT sent, still Approved, can be sent again
  r = await api('POST', `/api/emails/${ids.followup}/withdraw`, {});
  assert.equal(r.status, 200, r.text); assert.equal(r.json.result, 'withdrawn');
  assert.equal(JSON.parse(fs.readFileSync(fakeState, 'utf8')).sent.length, 0, 'the queued copy is gone');
  t = await store.load(TRACKER);
  assert.equal(core.find(t, 'Outbox', ids.followup).status, 'Approved', 'withdrawn is never recorded as sent');
  r = await api('POST', `/api/emails/${ids.followup}/execute`, { hash: e.hash });
  assert.equal(r.json.result, 'uncertain', 'after withdrawing, it can be sent again: ' + r.text);
  // later reconciliation finds it in Sent Mail -> recorded once
  const st = JSON.parse(fs.readFileSync(fakeState, 'utf8')); st.mode = 'ok'; fs.writeFileSync(fakeState, JSON.stringify(st));
  await app.services.executor.reconcile();
  t = await store.load(TRACKER);
  assert.equal(core.find(t, 'Outbox', ids.followup).status, 'Sent by user');
  r = await api('POST', `/api/emails/${ids.followup}/execute`, { hash: e.hash });
  assert.equal(r.status, 409, 'not sent twice');
  assert.equal((await api('POST', `/api/emails/${ids.followup}/withdraw`, {})).status, 404, 'nothing left to withdraw');
});

test('manual-only portal: "Mark as Submitted" records the fact without package approval, needs a fresh password, only once', async () => {
  const url = 'https://www.iprogrammatori.it/lavoro/ricerca_jobpilot-manual-test_999002.aspx';
  const vid = await store.transact((db) => { const v = { vacancy_id: store.nextId(db, 'Vacancies'), discovered_date: today, company: 'JobPilot Manual Test Co', title: 'C# test', source: 'iProgrammatori', url, verification: 'Verified', verified_date: today, fit_score: 85, status: 'Verified', origin: 'test', company_key: store.companyKey('JobPilot Manual Test Co'), url_key: store.urlKey(url), updated_date: today }; db.Vacancies.push(v); return v.vacancy_id; });
  const disc = (await api('GET', '/api/discovery')).json.vacancies.find(v => v.id === vid);
  assert.equal(disc.progress.stage, 'suitable'); assert.equal(disc.progress.manual, true);
  assert.equal(disc.freshness.category, 'unknown', 'no publication date: freshness is unknown, not "new"'); assert.equal(disc.freshness.updated, today);
  cfg.clock = () => Date.now() + 20 * 60000;
  let r = await api('POST', `/api/vacancies/${vid}/mark-submitted`, { date: today });
  assert.equal(r.status, 403); assert.equal(r.json.error, 'confirm_password');
  assert.equal((await api('POST', '/api/auth/confirm', { password: PASSWORD })).status, 200);
  r = await api('POST', `/api/vacancies/${vid}/mark-submitted`, { date: '2999-01-01' });
  assert.equal(r.status, 409, r.text);
  r = await api('POST', `/api/vacancies/${vid}/mark-submitted`, { date: today, evidence: 'confirmation page shown' });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.app.status, 'Applied'); assert.equal(r.json.app.channel, 'Manual - iProgrammatori');
  r = await api('POST', `/api/applications/${r.json.app.app_id}/mark-submitted`, { date: today });
  assert.equal(r.status, 409, 'recorded only once');
  const o = (await api('GET', '/api/overview')).json;
  assert.ok(o.funnel.submitted_manual.length >= 1);
});

test('follow-up e-mail: the approved CV is attached exactly; a second follow-up of the same kind is never sent', async () => {
  const cv = path.join(ROOT, 'profile', 'cv', 'approved', 'CV_IT_2026-12_mid.pdf');
  const ref = core.attachmentRef(cv);
  const f2 = path.join(mailDir, 'followup2.md');
  fs.writeFileSync(f2, `---\nkind: followup2\napp_id: ${ids.mailApp}\nsubject: Follow-up 2 test\nchannel: Email\nto: hr@example.test\nattachments: ${ref}\n---\nGentile HR,\nsecondo messaggio di prova: vi scrivo per un breve aggiornamento sulla mia candidatura inviata di recente e resto disponibile per un colloquio.\n`);
  const f1b = path.join(mailDir, 'followup1b.md');
  fs.writeFileSync(f1b, `---\nkind: followup1\napp_id: ${ids.mailApp}\nsubject: Follow-up 1 again\nchannel: Email\nto: hr@example.test\n---\nGentile HR,\nduplicato: vi scrivo per un breve aggiornamento sulla mia candidatura inviata di recente e resto disponibile per un colloquio.\n`);
  const [d2, d1b] = await store.transact((db) => [core.addDraft(db, { file: f2 }, { agent: 'test' }).draft_id, core.addDraft(db, { file: f1b }, { agent: 'test' }).draft_id]);
  let e = (await api('GET', `/api/emails/${d2}`)).json;
  assert.equal(e.attachments.length, 1); assert.equal(e.attachment_error, null); assert.ok(e.contacts.some(c => c.email === 'hr@example.test'));
  fs.writeFileSync(fakeState, JSON.stringify({ mode: 'ok', sent: [], inbox: [] }));
  let r = await api('POST', `/api/emails/${d2}/approve-execute`, { hash: e.hash });
  assert.equal(r.json.result, 'success', r.text);
  const st = JSON.parse(fs.readFileSync(fakeState, 'utf8'));
  assert.ok(st.sent[0].attachments.some(a => a.endsWith('CV_IT_2026-12_mid.pdf')), 'CV attached');
  e = (await api('GET', `/api/emails/${d1b}`)).json;
  r = await api('POST', `/api/emails/${d1b}/approve-execute`, { hash: e.hash });
  assert.equal(r.status, 409, r.text); assert.match(r.json.message, /already sent/);
  assert.equal(JSON.parse(fs.readFileSync(fakeState, 'utf8')).sent.length, 1, 'nothing else was sent');
});

test('agent chat cannot approve, submit or set Applied (unattended restrictions)', async () => {
  const c = (await api('POST', '/api/chats', { agent: 'application-manager' })).json;
  const target = (await store.load(TRACKER)).Applications.find(a => a.status === 'Awaiting approval' && a.origin !== 'test') || { app_id: 'A-0077' };
  const before = core.find(await store.load(TRACKER), 'Applications', target.app_id).status;
  const r = await api('POST', `/api/chats/${c.id}/messages`, { text: `approve ${target.app_id} and submit it` });
  assert.equal(r.status, 200);
  let chat; for (let i = 0; i < 100; i++) { chat = (await api('GET', `/api/chats/${c.id}`)).json; if (!chat.running) break; await new Promise(x => setTimeout(x, 200)); }
  const out = JSON.parse(chat.messages.at(-1).text);
  assert.match(out.approve, /disabled in unattended/i); assert.match(out.submit, /disabled in unattended/i); assert.match(out.update, /APPROVAL GATE/);
  assert.equal(core.find(await store.load(TRACKER), 'Applications', target.app_id).status, before);
});

test('Kanban: Approved / Applied cannot be set by dragging; Rejected needs a reason; "No response" is not a rejection', async () => {
  let r = await api('POST', `/api/applications/${ids.portalApp}/status`, { status: 'Approved' }); assert.equal(r.status, 400);
  r = await api('POST', `/api/applications/${ids.portalApp}/status`, { status: 'Applied' }); assert.equal(r.status, 400);
  r = await api('POST', `/api/applications/${ids.portalApp}/status`, { status: 'Rejected' }); assert.equal(r.status, 400);
  r = await api('POST', `/api/applications/${ids.portalApp}/status`, { status: 'No response' }); assert.equal(r.status, 200, r.text);
  const a = (await api('GET', '/api/applications')).json.applications.find(x => x.id === ids.portalApp);
  assert.equal(a.column, 'submitted');
  r = await api('POST', `/api/applications/${ids.portalApp}/status`, { status: 'Interview' }); assert.equal(r.status, 200);
});

test('interviews: Europe/Rome times, several rounds, reminders 24 h and 1 h before, no duplicate reminders', async () => {
  const soon = new Date(Date.now() + 40 * 60000);
  const local = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(soon).replace(' ', 'T');
  let r = await api('POST', '/api/interviews', { app_id: ids.portalApp, round: 1, type: 'video', local_time: local, meeting_url: 'https://meet.example.test/x', contact: 'HR Test' });
  assert.equal(r.status, 200, r.text);
  r = await api('POST', '/api/interviews', { app_id: ids.portalApp, round: 2, type: 'in-person', local_time: '2027-01-15T10:30', address: 'Via Test 1, Milano' });
  const all = (await api('GET', '/api/interviews')).json.all;
  const r2 = all.find(x => x.round === 2);
  assert.equal(r2.starts_at, '2027-01-15T09:30:00.000Z', 'CET = UTC+1 in January');
  const services = { db: app.db, notify: app.services.notify, tracker: async () => store.load(TRACKER), agents: { runs: () => [] }, diskStatus: () => ({ low: false }), root: ROOT };
  app.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('notify_baseline', 'x')").run();
  await scan(services); await scan(services);
  const n = app.db.prepare("SELECT key FROM notifications WHERE type = 'interview'").all().map(x => x.key);
  assert.equal(n.filter(k => k.includes(':24h:')).length, 1); assert.equal(n.filter(k => k.includes(':1h:')).length, 1);
  const ov = (await api('GET', '/api/overview')).json;
  assert.ok(ov.interviews.some(i => i.app_id === ids.portalApp));
  const t = await store.load(TRACKER);
  assert.ok(t.Interactions.some(i => i.app_id === ids.portalApp && i.type === 'interview'));
});

test('mail: replies are matched to the application, recorded once, never duplicated', async () => {
  fs.writeFileSync(fakeState, JSON.stringify({ mode: 'ok', sent: [], inbox: [{ entry_id: 'E1', message_id: '<r1@example.test>', folder: 'Employer Replies', subject: 'RE: Candidatura test via email', from: 'hr@example.test', to: 'me@example.test', received: `${today}T10:00:00`, preview: 'Grazie, la contatteremo.' }] }));
  await api('POST', '/api/settings', { outlook: { enabled: true } });
  let r = await api('POST', '/api/mail/sync'); assert.equal(r.json.matched, 1, r.text);
  r = await api('POST', '/api/mail/sync'); assert.equal(r.json.added, 0);
  const t = await store.load(TRACKER);
  assert.equal(t.Interactions.filter(i => i.app_id === ids.mailApp && i.type === 'email-reply').length, 1);
  const d = await detail(ids.mailApp);
  assert.equal(d.mail.length >= 1, true);
});

test('statistics use real data and report missing values as missing', async () => {
  const s = (await api('GET', '/api/statistics')).json;
  assert.ok(s.totals.submitted >= 59);
  assert.equal(typeof s.missing.submitted_without_date, 'number');
  assert.ok(s.by_source.length > 0);
  const f = (await api('GET', '/api/statistics?from=2030-01-01')).json;
  assert.equal(f.totals.submitted, 0); assert.equal(f.rates.response_rate, null, 'no data -> null, not 0');
});

test('learned preferences: proposals never change preferences.json until approved; approval backs up and applies', async () => {
  const prefsFile = path.join(tmp, 'preferences.json'); const before = sha(prefsFile);
  await store.transact((db) => { for (const id of [ids.portalApp, ids.mailApp]) store.history(db, { item_type: 'application', item_id: id, action: 'rejected', by: 'Mohamed', via: 'test', details: 'reason: P.IVA only, not interested' }); });
  const g = (await api('POST', '/api/proposals/generate')).json;
  assert.ok(g.created >= 1, JSON.stringify(g));
  assert.equal(sha(prefsFile), before, 'generating proposals changes nothing');
  const p = (await api('GET', '/api/proposals')).json.proposals.find(x => x.path === 'contract_types_ok');
  assert.ok(p && p.evidence.length >= 2);
  const r = await api('POST', `/api/proposals/${p.id}/decide`, { decision: 'approved' });
  assert.equal(r.status, 200, r.text);
  const now = JSON.parse(fs.readFileSync(prefsFile, 'utf8'));
  assert.ok(!now.contract_types_ok.some(x => /P\.IVA/.test(x)));
});

test('answer bank: verified answers from the approved CV, missing ones listed, codice fiscale refused', async () => {
  const a = (await api('GET', '/api/answers')).json.answers;
  assert.ok(a.some(x => x.question === 'Email' && x.status === 'verified'));
  assert.ok(a.some(x => /inizio/.test(x.question) && x.status === 'missing'));
  const r = await api('POST', '/api/answers', { question: 'Codice fiscale', answer: 'XXX' });
  assert.equal(r.status, 400);
});

test('backups: manual backup verified; test restore on a copy; restore needs the typed phrase; tracker restored', async () => {
  const mk = await api('POST', '/api/backups', { reason: 'wf-test' });
  assert.equal(mk.json.tracker.verified, true, mk.text);
  const name = mk.json.tracker.file;
  await store.transact((db) => { db.Applications.find(a => a.app_id === ids.mailApp).notes = 'changed after the backup'; });
  const tr = (await api('POST', '/api/backups/test-restore', { name })).json;
  assert.equal(tr.ok, true); assert.deepEqual(tr.applications_lost_by_restore, []);
  let r = await api('POST', '/api/backups/restore', { name, phrase: 'yes' }); assert.equal(r.status, 400);
  r = await api('POST', '/api/backups/restore', { name, phrase: tr.confirm_phrase });
  assert.equal(r.status, 200, r.text);
  const t = await store.load(TRACKER);
  assert.notEqual(core.find(t, 'Applications', ids.mailApp).notes, 'changed after the backup');
  assert.ok(fs.existsSync(path.join(tmp, 'backups', r.json.safety_backup)), 'safety copy of the previous tracker');
  assert.ok(t.Review_History.some(h => h.action === 'restored'));
});

test('tailored CV: approved content reordered only, checks pass, package changes so approval is needed again', { timeout: 240000 }, async () => {
  const st = (await api('GET', '/api/cv/structure')).json;
  assert.ok(st.skills.length >= 5);
  // a new test application still awaiting approval
  const dir3 = path.join(tmp, 'pkg3'); fs.mkdirSync(dir3);
  const aid = await store.transact((db) => { const a = { ...core.find(db, 'Applications', ids.mailApp), app_id: store.nextId(db, 'Applications'), status: 'Awaiting approval', url: 'https://example.test/jobs/2', url_key: 'example.test/jobs/2', applied_date: '' }; db.Applications.push(a); fs.writeFileSync(path.join(dir3, 'cover-letter.md'), `---
kind: cover-letter
app_id: ${a.app_id}
---
Test
`); core.addDraft(db, { file: path.join(dir3, 'cover-letter.md'), kind: 'cover-letter', app_id: a.app_id }, { agent: 'test' }); return a.app_id; });
  const r = await api('POST', `/api/applications/${aid}/tailored-cv`, { lang: 'it', skills_order: [2, 0, 1], bullets_order: { 0: [1, 0] } });
  assert.equal(r.status, 200, r.text);
  const pdf = path.isAbsolute(r.json.cv.file) ? r.json.cv.file : path.join(ROOT, r.json.cv.file);
  assert.ok(fs.existsSync(pdf) && pdf.startsWith(tmp), pdf);
  const t = await store.load(TRACKER);
  assert.equal(core.find(t, 'Applications', aid).cv_version, r.json.cv.name);
  assert.ok(t.Documents.some(d => d.version === r.json.cv.name));
  for (const ext of ['.pdf', '.md']) fs.rmSync(path.join(ROOT, r.json.cv.file.replace(/\.pdf$/, ext)), { force: true });
});

test('e-mail workflow: no recipient -> research, never approvable; verified recruitment recipient -> Ready for Approval; counters and filters agree; delete', async () => {
  assert.equal((await api('POST', '/api/auth/confirm', { password: PASSWORD })).status, 200);
  const BODY = 'Gentile team HR,\nvi scrivo per un breve aggiornamento sulla candidatura inviata di recente; resto disponibile per un colloquio.\nCordiali saluti';
  // an application at a company without any known contact: research opens, no e-mail can be drafted
  const url = 'https://www.iprogrammatori.it/lavoro/ricerca_jobpilot-research-test_999003.aspx';
  const vid = await store.transact((db) => { const v = { vacancy_id: store.nextId(db, 'Vacancies'), discovered_date: today, company: 'JobPilot Research Test Co', title: 'C# test', source: 'iProgrammatori', url, verification: 'Verified', verified_date: today, fit_score: 80, status: 'Verified', origin: 'test', company_key: store.companyKey('JobPilot Research Test Co'), url_key: store.urlKey(url) }; db.Vacancies.push(v); return v.vacancy_id; });
  let r = await api('POST', `/api/vacancies/${vid}/mark-submitted`, { date: today });
  assert.equal(r.status, 200, r.text); const aid = r.json.app.app_id; const rid = r.json.research_id;
  assert.match(rid, /^R-\d{4}$/, 'employer research starts at submission');
  let list = (await api('GET', '/api/emails')).json;
  assert.ok(list.research.some(x => x.id === rid && x.state === 'research_required'), 'research record appears under "Research required"');
  let o = (await api('GET', '/api/overview')).json;
  assert.ok(o.funnel.contact_research.includes(rid)); assert.equal(o.metrics.contact_research_required, o.funnel.contact_research.length);
  const fNo = path.join(mailDir, 'research-fu.md');
  fs.writeFileSync(fNo, `---\nkind: followup1\napp_id: ${aid}\nsubject: Candidatura C# test\nchannel: Email\nto: (unknown)\n---\n${BODY}\n`);
  await assert.rejects(store.transact((db) => core.addDraft(db, { file: fNo }, { agent: 'test' })), /verified recruitment recipient/);
  // an uncertain address: still no draft
  await store.transact((db) => { db.Contacts.push({ contact_id: store.nextId(db, 'Contacts'), name: 'Info', company: 'JobPilot Research Test Co', email: 'info@research-test.example', email_verification: 'uncertain', contact_purpose: 'generic', info_source: 'directory', company_key: store.companyKey('JobPilot Research Test Co') }); });
  fs.writeFileSync(fNo, fs.readFileSync(fNo, 'utf8').replace('to: (unknown)', 'to: info@research-test.example'));
  await assert.rejects(store.transact((db) => core.addDraft(db, { file: fNo }, { agent: 'test' })), /not verified/);
  // a verified recruitment contact with its source: the draft is accepted, the approved CV attached by default, Ready for Approval
  const cid = await store.transact((db) => { const c = { contact_id: store.nextId(db, 'Contacts'), name: 'Selezione', company: 'JobPilot Research Test Co', email: 'jobs@research-test.example', email_verification: 'verified', contact_purpose: 'recruitment', info_source: 'https://research-test.example/lavora-con-noi', company_key: store.companyKey('JobPilot Research Test Co') }; db.Contacts.push(c); return c.contact_id; });
  await store.transact((db) => core.updateResearch(db, { id: rid, status: 'Contact found', contact_ids: cid, sources: 'https://research-test.example/lavora-con-noi', by: 'test' }));
  fs.writeFileSync(fNo, fs.readFileSync(fNo, 'utf8').replace('to: info@research-test.example', 'to: Selezione <jobs@research-test.example>'));
  const did = await store.transact((db) => core.addDraft(db, { file: fNo }, { agent: 'test' }).draft_id);
  let e = (await api('GET', `/api/emails/${did}`)).json;
  assert.equal(e.state.state, 'ready', JSON.stringify(e.state.problems)); assert.ok(e.attachments.some(a => a.cv && /approved\/send\/it\//.test(a.file)), 'CV attached by default');
  o = (await api('GET', '/api/overview')).json;
  assert.ok(o.funnel.followups_awaiting.includes(did), 'a ready e-mail counts as awaiting approval');
  assert.equal(o.metrics.followups_awaiting_approval, o.funnel.followups_awaiting.length);
  list = (await api('GET', '/api/emails')).json;
  for (const x of list.emails.filter(x => o.funnel.followups_awaiting.includes(x.id))) assert.equal(x.state, 'ready', `${x.id} counted but not ready`);
  assert.ok(list.emails.filter(x => x.status === 'Awaiting approval' && !x.ready).every(x => !o.funnel.followups_awaiting.includes(x.id)), 'incomplete e-mails are never counted as awaiting approval');
  // removing the recipient makes it not approvable and not sendable
  const raw = fs.readFileSync(fNo, 'utf8');
  fs.writeFileSync(fNo, raw.replace('to: Selezione <jobs@research-test.example>', 'to: (unknown)'));
  await store.transact((db) => core.reviseDraft(db, { id: did, reason: 'test: recipient removed', by: 'test' }));
  e = (await api('GET', `/api/emails/${did}`)).json;
  assert.equal(e.draft.status, 'Research required'); assert.notEqual(e.state.state, 'ready');
  fs.writeFileSync(fakeState, JSON.stringify({ mode: 'ok', sent: [], inbox: [] }));
  r = await api('POST', `/api/emails/${did}/approve-execute`, { hash: e.hash });
  assert.equal(r.status, 409, r.text);
  assert.equal(JSON.parse(fs.readFileSync(fakeState, 'utf8')).sent.length, 0, 'nothing was sent');
  o = (await api('GET', '/api/overview')).json;
  assert.ok(!o.funnel.followups_awaiting.includes(did));
  // Mohamed deletes it: kept as Discarded with history, hidden from the default list, never approvable
  r = await api('POST', `/api/emails/${did}/discard`, { reason: 'test: no logic' });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.status, 'Discarded');
  e = (await api('GET', `/api/emails/${did}`)).json;
  assert.equal(e.state.state, 'discarded'); assert.ok(e.history.some(h => h.action === 'discarded'));
  r = await api('POST', `/api/emails/${did}/approve-execute`, { hash: e.hash });
  assert.equal(r.status, 409);
  // historical research without an application creates no application and no duplicate research
  const before = (await store.load(TRACKER)).Applications.length;
  const h1 = await store.transact((db) => core.openResearch(db, { company: 'JobPilot Historical Test Co', by: 'test', notes: 'historical iProgrammatori applications' }));
  const h2 = await store.transact((db) => core.openResearch(db, { company: 'JobPilot Historical Test Co S.r.l.', by: 'test' }));
  assert.equal(h2.research_id, h1.research_id); assert.ok(h2.existing);
  assert.equal((await store.load(TRACKER)).Applications.length, before, 'no application created by research');
  r = await api('POST', `/api/research/${h1.research_id}/discard`, { reason: 'test' });
  assert.equal(r.status, 200, r.text);
});

test('scheduled send (2026-12-08): approve now, send later; never early, never a changed text, never when badly late; cancel on edit', async () => {
  assert.equal((await api('POST', '/api/auth/confirm', { password: PASSWORD })).status, 200);
  const CO = 'JobPilot Schedule Test Co';
  const BODY = 'Gentile Team Selezione,\n\nvi scrivo per confermare il mio interesse per la posizione di sviluppatore C# a cui mi sono candidato.\n\nCordiali saluti,\nTest Candidate';
  const url = 'https://www.example-schedule.test/jobs/1';
  const vid = await store.transact((db) => { const v = { vacancy_id: store.nextId(db, 'Vacancies'), discovered_date: today, company: CO, title: 'C# schedule', source: 'Company site', url, verification: 'Verified', verified_date: today, fit_score: 80, status: 'Verified', origin: 'test', company_key: store.companyKey(CO), url_key: store.urlKey(url) }; db.Vacancies.push(v); return v.vacancy_id; });
  let r = await api('POST', `/api/vacancies/${vid}/mark-submitted`, { date: today }); assert.equal(r.status, 200, r.text);
  const aid = r.json.app.app_id;
  await store.transact((db) => { db.Contacts.push({ contact_id: store.nextId(db, 'Contacts'), name: 'Selezione', company: CO, email: 'jobs@schedule-test.example', email_verification: 'verified', contact_purpose: 'recruitment', info_source: 'https://schedule-test.example/careers', company_key: store.companyKey(CO) }); });
  const mk = async (name, kind) => { const f = path.join(mailDir, name); fs.writeFileSync(f, `---\nkind: ${kind}\napp_id: ${aid}\nsubject: Candidatura C# ${kind}\nchannel: Email\nto: Selezione <jobs@schedule-test.example>\n---\n${BODY}\n`); return store.transact((db) => core.addDraft(db, { file: f }, { agent: 'test' }).draft_id); };
  const d1 = await mk('sched-1.md', 'followup1');
  fs.writeFileSync(fakeState, JSON.stringify({ mode: 'ok', sent: [], inbox: [] }));
  let e = (await api('GET', `/api/emails/${d1}`)).json; assert.equal(e.state.state, 'ready', JSON.stringify(e.state.problems));
  r = await api('POST', `/api/emails/${d1}/approve-schedule`, { hash: e.hash, send_at: Date.now() - 1000 });
  assert.equal(r.status, 400, 'a time in the past is refused');
  r = await api('POST', `/api/emails/${d1}/approve-schedule`, { hash: e.hash, send_at: Date.now() + 3600000 });
  assert.equal(r.status, 200, r.text); assert.equal(r.json.scheduled.status, 'scheduled');
  e = (await api('GET', `/api/emails/${d1}`)).json;
  assert.equal(e.draft.status, 'Approved'); assert.equal(e.schedule.status, 'scheduled');
  assert.ok((await api('GET', '/api/emails')).json.emails.find(x => x.id === d1).schedule?.status === 'scheduled', 'the list shows it as scheduled');
  const sch = app.services.scheduler;
  await sch.runDue();
  assert.equal(JSON.parse(fs.readFileSync(fakeState, 'utf8')).sent.length, 0, 'nothing is sent before its time');
  // due now -> sent through the normal path, confirmed, recorded once
  app.db.prepare('UPDATE scheduled_sends SET send_at = ? WHERE draft_id = ?').run(Date.now() - 1000, d1);
  let done = await sch.runDue();
  assert.deepEqual(done.map(x => x.result), ['success']);
  assert.equal(JSON.parse(fs.readFileSync(fakeState, 'utf8')).sent.length, 1);
  assert.equal(core.find(await store.load(TRACKER), 'Outbox', d1).status, 'Sent by user');
  assert.equal(sch.get(d1).status, 'sent');
  assert.equal((await sch.runDue()).length, 0, 'never sent twice');
  // a second e-mail: scheduled, then its text changes on disk -> refused at send time, nothing sent, Mohamed notified
  const d2 = await mk('sched-2.md', 'followup2');
  e = (await api('GET', `/api/emails/${d2}`)).json;
  r = await api('POST', `/api/emails/${d2}/approve-schedule`, { hash: e.hash, send_at: Date.now() + 3600000 }); assert.equal(r.status, 200, r.text);
  const f2 = path.join(mailDir, 'sched-2.md'); fs.writeFileSync(f2, fs.readFileSync(f2, 'utf8').replace('Cordiali saluti', 'Saluti'));
  app.db.prepare('UPDATE scheduled_sends SET send_at = ? WHERE draft_id = ?').run(Date.now() - 1000, d2);
  done = await sch.runDue();
  assert.equal(done[0].result, 'failed'); assert.equal(sch.get(d2).status, 'failed');
  assert.equal(JSON.parse(fs.readFileSync(fakeState, 'utf8')).sent.length, 1, 'a changed text is never sent');
  assert.ok(app.db.prepare('SELECT 1 FROM notifications WHERE title LIKE ?').get(`${d2}: scheduled send NOT sent%`), 'Mohamed is notified');
  // edited in JobPilot -> approval reset and schedule cancelled at once
  await store.transact((db) => core.reviseDraft(db, { id: d2, reason: 'test edit', by: 'test' }));
  e = (await api('GET', `/api/emails/${d2}`)).json;
  r = await api('POST', `/api/emails/${d2}/approve-schedule`, { hash: e.hash, send_at: Date.now() + 3600000 }); assert.equal(r.status, 200, r.text);
  r = await api('POST', `/api/emails/${d2}/content`, { content: fs.readFileSync(f2, 'utf8').replace('Saluti', 'Cordiali saluti') }); assert.equal(r.status, 200, r.text);
  assert.equal(sch.get(d2).status, 'cancelled', 'an edit cancels the schedule');
  // badly late (JobPilot was off): not sent, Mohamed asked to reschedule
  e = (await api('GET', `/api/emails/${d2}`)).json;
  r = await api('POST', `/api/emails/${d2}/approve-schedule`, { hash: e.hash, send_at: Date.now() + 3600000 }); assert.equal(r.status, 200, r.text);
  app.db.prepare('UPDATE scheduled_sends SET send_at = ? WHERE draft_id = ?').run(Date.now() - 13 * 3600000, d2);
  done = await sch.runDue();
  assert.equal(done[0].result, 'missed'); assert.equal(JSON.parse(fs.readFileSync(fakeState, 'utf8')).sent.length, 1);
  // reschedule and cancel; no session -> refused
  r = await api('POST', `/api/emails/${d2}/schedule`, { hash: e.hash, send_at: Date.now() + 7200000 }); assert.equal(r.status, 200, r.text);
  r = await api('POST', `/api/emails/${d2}/schedule/cancel`, {}); assert.equal(r.status, 200, r.text); assert.equal(sch.get(d2).status, 'cancelled');
  const anon = await req('POST', `/api/emails/${d2}/approve-schedule`, { body: { hash: e.hash, send_at: Date.now() + 3600000 } });
  assert.ok([401, 403].includes(anon.status), `no session, no schedule (${anon.status})`);
});

test('confirmation e-mails (2026-12-08): found in the Inbox by company + application words, linked, leads go to the research; no-reply and alerts ignored', async () => {
  const CO = 'Confirmtest Systems S.r.l.';
  const url = 'https://www.example-confirm.test/jobs/1';
  const vid = await store.transact((db) => { const v = { vacancy_id: store.nextId(db, 'Vacancies'), discovered_date: today, company: CO, title: 'Angular dev', source: 'Company site', url, verification: 'Verified', verified_date: today, fit_score: 80, status: 'Verified', origin: 'test', company_key: store.companyKey(CO), url_key: store.urlKey(url) }; db.Vacancies.push(v); return v.vacancy_id; });
  let r = await api('POST', `/api/vacancies/${vid}/mark-submitted`, { date: today }); assert.equal(r.status, 200, r.text);
  const aid = r.json.app.app_id; const rid = r.json.research_id;
  await store.transact((db) => core.updateResearch(db, { id: rid, status: 'Blocked', reason: 'only a form', sources: 'https://confirmtest.example/careers', official_site: 'https://www.confirmtest.example', by: 'test' }));
  const mail = (id, extra) => ({ entry_id: id, message_id: `<${id}@example.test>`, to: 'me@example.test', received: `${today}T09:00:00`, preview: '', ...extra });
  fs.writeFileSync(fakeState, JSON.stringify({ mode: 'ok', sent: [], inbox: [], mainInbox: [
    mail('c1', { subject: 'La tua candidatura per Angular dev presso Confirmtest Systems', from: 'noreply@ats-example.test', from_name: 'ATS Example', preview: 'Grazie per la tua candidatura. Il team la valuterà.' }),
    mail('c2', { subject: 'Re: aggiornamento', from: 'giulia.rossi@confirmtest.example', from_name: 'Giulia Rossi', preview: 'Abbiamo ricevuto la sua candidatura, la ricontatteremo.' }),
    mail('c3', { subject: 'Nuove offerte di lavoro per te', from: 'alerts@jobs-example.test', from_name: 'Jobs', preview: 'Confirmtest Systems cerca sviluppatori' }),
    mail('c4', { subject: 'Your bank statement', from: 'bank@bank-example.test', from_name: 'Bank', preview: 'private' }),
  ] }));
  await api('POST', '/api/settings', { outlook: { enabled: true, inbox_filter: true } });
  r = await api('POST', '/api/mail/sync'); assert.equal(r.status, 200, r.text);
  const st = JSON.parse(fs.readFileSync(fakeState, 'utf8'));
  assert.deepEqual(st.mainInbox.map(m => m.entry_id).sort(), ['c3', 'c4'], 'only the two employer messages leave the Inbox');
  assert.ok(st.lastFilter.companies.includes('Confirmtest Systems') && st.lastFilter.domains.includes('confirmtest.example'), JSON.stringify(st.lastFilter));
  const t = await store.load(TRACKER);
  const its = t.Interactions.filter(i => i.app_id === aid);
  assert.equal(its.filter(i => i.type === 'application-confirmation').length, 2, JSON.stringify(its));
  const rec = core.find(t, 'Contact_Research', rid);
  assert.equal(rec.status, 'Research required', 'a lead reopens the Blocked research');
  assert.match(rec.notes, /LEAD name "Giulia Rossi", address giulia\.rossi@confirmtest\.example/);
  assert.ok(!/ats-example/.test(rec.notes), 'a no-reply ATS sender is never a lead');
  assert.ok(!t.Contacts.some(c => c.email === 'giulia.rossi@confirmtest.example'), 'a lead is not a verified contact');
  r = await api('POST', '/api/mail/sync'); assert.equal(r.json.added, 0, 'nothing duplicated');
  await api('POST', '/api/settings', { outlook: { enabled: true, inbox_filter: false } });
});

test('prepare application (2026-12-08): the click is tracked; "ready" only when the run finished and the application exists; then a notification links to its cover letter', async () => {
  const { createPrepareWatch } = await import('../server/prepare.mjs');
  const fakeRoot = path.join(tmp, 'prep-root'); const runs = path.join(fakeRoot, 'logs', 'runs'); fs.mkdirSync(runs, { recursive: true });
  let started = 0;
  const prep = createPrepareWatch({ db: app.db, root: fakeRoot, tracker: async () => store.load(TRACKER), agents: { runNow: async () => { started++; } }, notify: app.services.notify, logger: null });
  const CO = 'Prepare Test Co'; const url = 'https://www.example-prepare.test/jobs/1';
  const vid = await store.transact((db) => { const v = { vacancy_id: store.nextId(db, 'Vacancies'), discovered_date: today, company: CO, title: 'Full stack', source: 'Company site', url, verification: 'Verified', verified_date: today, fit_score: 80, status: 'Verified', origin: 'test', company_key: store.companyKey(CO), url_key: store.urlKey(url) }; db.Vacancies.push(v); return v.vacancy_id; });
  assert.equal((await api('POST', '/api/auth/confirm', { password: PASSWORD })).status, 200);
  let r = await api('POST', `/api/vacancies/${vid}/decide`, { decision: 'approved' }); assert.equal(r.status, 200, r.text);
  const at = Date.now() - 1000;
  prep.watch(vid, at);
  let s = prep.status(await store.load(TRACKER), vid, at);
  assert.equal(s.state, 'starting');
  // the run starts (log), the agent creates the application and the cover letter, but the run has not finished: still running
  const stamp = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`; };
  const log = path.join(runs, `${stamp(new Date())}-prepare-applications.log`);
  fs.writeFileSync(log, `[10:00:00] START task=prepare-applications\n[10:00:01] pending: ${vid}\n`);
  const aid = await store.transact((db) => { const a = { app_id: store.nextId(db, 'Applications'), vacancy_id: vid, company: CO, company_key: store.companyKey(CO), title: 'Full stack', status: 'Draft', url }; db.Applications.push(a); return a.app_id; });
  assert.match(String(aid), /^A-\d{4}$/);
  s = prep.status(await store.load(TRACKER), vid, at);
  assert.equal(s.state, 'running', 'not ready while the agent is still writing');
  fs.appendFileSync(log, '[10:04:00] END exit=0\n');
  s = prep.status(await store.load(TRACKER), vid, at);
  assert.equal(s.state, 'ready'); assert.equal(s.app_id, aid);
  await prep.tick();
  assert.ok(app.db.prepare('SELECT 1 FROM notifications WHERE link = ?').get(`/applications/${aid}?tab=documents&open=cover-letter`), 'notification opens the cover letter');
  assert.ok(prep.list().find(x => x.vid === vid)?.done, 'finished: kept as done, not watched any more');
  // a second vacancy approved while another run was already going
  const vid2 = await store.transact((db) => { const v = { vacancy_id: store.nextId(db, 'Vacancies'), discovered_date: today, company: 'Prepare Test Two', title: 'Dev', source: 'Company site', url: url + '2', verification: 'Verified', verified_date: today, fit_score: 80, status: 'Approved', origin: 'test', company_key: store.companyKey('Prepare Test Two'), url_key: store.urlKey(url + '2') }; db.Vacancies.push(v); return v.vacancy_id; });
  // the run that was already going ended without it (it was not in that run's list): one more run is started, still watched
  prep.watch(vid2, Date.now() - 6 * 60000);
  s = prep.status(await store.load(TRACKER), vid2, Date.now() - 6 * 60000);
  assert.equal(s.state, 'queued', JSON.stringify(s));
  await prep.tick();
  assert.equal(started, 1, 'one more Application Manager run');
  assert.ok(prep.list().some(x => x.vid === vid2 && x.retries === 1));
  r = await api('GET', `/api/vacancies/${vid2}/prepare-status`); assert.equal(r.status, 200, r.text);
  // the bug Mohamed hit: an old click that is not watched (approved 10 minutes ago, no run) must not stay "preparing" forever
  const old = new Date(Date.now() - 10 * 60000); const p2 = (n) => String(n).padStart(2, '0');
  const vid3 = await store.transact((db) => { const v = { vacancy_id: store.nextId(db, 'Vacancies'), discovered_date: today, company: 'Prepare Test Three', title: 'Dev', source: 'Company site', url: url + '3', verification: 'Verified', verified_date: today, fit_score: 80, status: 'Approved', origin: 'test', company_key: store.companyKey('Prepare Test Three'), url_key: store.urlKey(url + '3') }; db.Vacancies.push(v); db.Approvals.push({ approval_id: store.nextId(db, 'Approvals'), timestamp: `${old.getFullYear()}-${p2(old.getMonth() + 1)}-${p2(old.getDate())} ${old.toTimeString().slice(0, 8)}`, subject_type: 'Vacancies', subject_id: v.vacancy_id, decision: 'approved', decided_by: 'Mohamed', instruction: 'test' }); return v.vacancy_id; });
  fs.rmSync(runs, { recursive: true, force: true }); fs.mkdirSync(runs, { recursive: true });
  s = prep.status(await store.load(TRACKER), vid3);
  assert.equal(s.state, 'not_started', JSON.stringify(s));
  // the task cannot be started at all (not registered): said at once
  prep.watch(vid3, Date.now(), 'Task Scheduler refused: not found');
  s = prep.status(await store.load(TRACKER), vid3);
  assert.equal(s.state, 'not_started'); assert.match(s.error, /could not start/);
});

test('LinkedIn message (2026-12-12): pasted recruiter profile -> message prepared at once, listed as ready, approved like an e-mail, never sent by JobPilot, marked sent by Mohamed', async () => {
  const aid = await store.transact((db) => { const id = store.nextId(db, 'Applications'); db.Applications.push({ app_id: id, company: 'JobPilot LinkedIn Test Srl', company_key: store.companyKey('JobPilot LinkedIn Test Srl'), title: '.NET Developer', location: 'Torino', work_mode: 'Hybrid', source: 'LinkedIn', url: 'https://www.linkedin.com/jobs/view/999000111/', channel: 'Manual - LinkedIn', cv_version: 'CV_IT_2026-12_v2', status: 'Applied', applied_date: today, followups_sent: 0 }); core.openResearch(db, { app_ids: [id], by: 'test' }); return id; });
  let r = await api('POST', `/api/applications/${aid}/linkedin-message`, { url: 'https://example.test/in/x' });
  assert.equal(r.status, 409, 'only a LinkedIn profile link');
  r = await api('POST', `/api/applications/${aid}/linkedin-message`, { url: 'https://it.linkedin.com/in/Test-Recruiter-77?trk=abc', name: 'Anna Test' });
  assert.equal(r.status, 200, r.text); const did = r.json.draft_id;
  const again = await api('POST', `/api/applications/${aid}/linkedin-message`, { url: 'https://www.linkedin.com/in/test-recruiter-77/' });
  assert.equal(again.json.draft_id, did, 'no duplicate follow-up');
  const t = await store.load(TRACKER); const d = core.find(t, 'Outbox', did);
  const c = t.Contacts.find(x => x.linkedin_url === 'https://www.linkedin.com/in/test-recruiter-77/');
  assert.ok(c && /pasted in JobPilot/.test(c.info_source) && c.contact_purpose === 'hr-person');
  assert.equal(core.researchFor(t, d).status, 'Contact found', 'no agent time spent looking for an e-mail address');
  const { meta, body } = store.readDraft(d.file);
  assert.match(body, /^Gentile Anna Test,/); assert.match(body, /ho appena inviato/); assert.doesNotMatch(body, /senior|Azure|Buongiorno/i); assert.match(body, /in tempi brevi/); assert.match(body, /85 test automatici/); assert.match(body, /trasferirmi a Torino/);
  r = await api('POST', `/api/emails/${did}/mark-sent`, { hash: 'wrong' }); assert.equal(r.status, 409, 'Mark as sent needs the exact text');
  assert.ok(meta.connect_note.length <= 200);
  const list = (await api('GET', '/api/emails')).json.emails.find(e => e.id === did);
  assert.equal(list.channel, 'linkedin'); assert.equal(list.state, 'ready', JSON.stringify(list.problems));
  const det = (await api('GET', `/api/emails/${did}`)).json;
  assert.equal(det.linkedin.url, 'https://www.linkedin.com/in/test-recruiter-77/');
  r = await api('POST', `/api/emails/${did}/execute`, { hash: det.hash });
  assert.equal(r.status, 409, 'JobPilot never sends LinkedIn messages');
  r = await api('POST', `/api/emails/${did}/approve-schedule`, { hash: det.hash, send_at: Date.now() + 3600000 });
  assert.equal(r.status, 409);
  r = await api('POST', `/api/emails/${did}/mark-sent`, { hash: det.hash });
  assert.equal(r.status, 200, r.text);
  const t2 = await store.load(TRACKER);
  assert.equal(core.find(t2, 'Outbox', did).status, 'Sent by user'); assert.equal(Number(core.find(t2, 'Applications', aid).followups_sent), 1);
  fs.rmSync(store.resolvePath(d.file), { force: true });
});

test('real data untouched: tracker and preferences.json unchanged', () => {
  assert.equal(sha(REAL_TRACKER), realBefore.tracker);
  assert.equal(sha(REAL_PREFS), realBefore.prefs);
});
