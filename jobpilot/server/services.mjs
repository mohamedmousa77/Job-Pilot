// JobPilot services and API routes (everything after login). Wiring of: tracker views and writes, Approve & Execute,
// agents, chats, discovery, documents, answer bank, preferences, Outlook, interviews, statistics, notifications,
// backups/recovery, settings, Windows integration status.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { load, diskStatus, readDraft, relPath, ROOT } from '../../tools/lib/store.mjs';
import * as core from '../../tools/lib/review-core.mjs';
import * as view from './tracker-view.mjs';
import * as actions from './actions.mjs';
import * as data from './data.mjs';
import * as knowledge from './knowledge.mjs';
import * as recovery from './recovery.mjs';
import { createNotifier, scan } from './notify.mjs';
import { createExecutor } from './executor.mjs';
import { createScheduler } from './schedule.mjs';
import { createPrepareWatch } from './prepare.mjs';
import { createAgents, TASKS } from './agents.mjs';
import { createChat, AGENT_NAMES } from './chat.mjs';
import { bridge } from './outlook.mjs';
import { syncMail, mailList, assignMail } from './mail.mjs';
import { PLATFORMS } from './portals.mjs';
import { openTab } from './browser.mjs';
import { getSettings, saveSettings, setMeta, getMeta, audit } from './db.mjs';

const LOGIN_URLS = { iprogrammatori: 'https://www.iprogrammatori.it/auth/', linkedin: 'https://www.linkedin.com/login', indeed: 'https://secure.indeed.com/auth', infojobs: 'https://www.infojobs.it/candidate/candidate-login/candidate-login.xhtml' };
const ID = /^[AVDPR]-\d{4}$/;

export function createServices({ db, cfg, logger, HttpError }) {
  const root = cfg.jobsearchRoot;
  const tracker = view.trackerDb;
  const notify = createNotifier({ db, cfg, logger });
  const executor = createExecutor({ db, cfg, notify, logger });
  const agents = createAgents({ root, tracker });
  const scheduler = createScheduler({ db, executor, notify, logger });
  const prep = createPrepareWatch({ db, root, tracker, agents, notify, logger });
  // Mohamed, 2026-12-11: an application sent BY E-MAIL is handled from E-mails too ("Ready for approval"). Approving or
  // sending it there IS the application's Approve & Execute (package = this e-mail + the approved CV): on a confirmed send the
  // application is recorded as submitted. Refused when the application has other documents (then: Applications).
  async function appEmailOf(id) {
    const t = await tracker(); const d = core.find(t, 'Outbox', id);
    if (!d || d.kind !== 'application-email') return null;
    const appId = String(d.app_id || '').split(',')[0].trim();
    const pkg = core.packageContents(t, appId);
    const others = pkg.parts.filter(p => /^(cover-letter|application-email) /.test(p.role) && !p.role.endsWith(' ' + d.draft_id));
    if (others.length) throw new HttpError(409, 'refused', `${id} is part of application ${appId} together with ${others.map(p => p.role).join(', ')}: approve it in Applications.`);
    return { t, d, appId, pkg };
  }
  async function approveAppEmail(x, draftHash) {
    if (!draftHash || draftHash !== readDraft(x.d.file).hash) throw new HttpError(409, 'refused', 'The e-mail changed since you opened it. Review it again.');
    const st = core.emailState(x.t, x.d);
    if (st.problems.length) throw new HttpError(409, 'refused', `This e-mail is not ready for approval: ${st.problems.join('; ')}`);
    return actions.approveApplication(x.appId, { expectedHash: x.pkg.hash });
  }
  function approvedAppEmail(x, draftHash) {
    const st = core.approvalStatus(x.t, x.appId);
    if (!st.valid || x.d.status !== 'Approved' || x.d.approved_hash !== draftHash) throw new HttpError(409, 'refused', 'Approve this exact version first.');
    return st.hash;
  }
  const dropSchedule = (id) => { if (scheduler.get(id)?.status === 'scheduled') scheduler.cancel(id); };
  const chat = createChat({ db, root, logger, notify });
  const bad = (m, s = 400) => new HttpError(s, 'bad_input', m);
  const need = (cond, m) => { if (!cond) throw bad(m); };
  const idOk = (id, p) => { if (!ID.test(id) || !id.startsWith(p)) throw bad('bad id'); return id; };

  // ------------------------------------------------------------ background work (only while JobPilot runs)
  const timers = [];
  let busy = false;
  async function tick() {
    if (busy || cfg.noBackground) return; busy = true;
    try {
      await scan({ db, notify, tracker, agents, diskStatus, root });
      await prep.tick().catch(e => logger.error(e));
      const s = getSettings(db);
      const last = Date.parse(getMeta(db, 'mail_last_sync') || 0) || 0;
      if (s.outlook.enabled && Date.now() - last > s.outlook.sync_minutes * 60000) { await syncMail({ db, tracker, notify, logger }); await executor.reconcile(); }
    } catch (e) { logger.error(e); } finally { busy = false; }
  }
  if (!cfg.noBackground) { timers.push(setTimeout(tick, 5000)); timers.push(setInterval(tick, 120000)); }
  // Scheduled sends run on their own timer (a send can take ~2 minutes to confirm; it must not block the main tick).
  if (!cfg.noBackground) timers.push(setInterval(() => scheduler.runDue().catch(e => logger.error(e)), 60000));
  knowledge.seedAnswers(db).catch(e => logger.error(e));

  function routes(route, readJson) {
    const S = { auth: 'session' }; const SENS = { auth: 'session', sensitive: true };
    const body = (ctx) => readJson(ctx.req);
    const q = (ctx, k) => ctx.url.searchParams.get(k);

    // -------------------------------------------------- overview + notifications
    route('GET', '/api/overview', S, async () => ({ ...(await view.overview({ minFit: Number(getSettings(db).general.min_fit_notify || 70) })), interviews: data.upcomingInterviews(db, 14), notifications_unread: notify.unread(), chats_running: chat.busy().length }));
    route('GET', '/api/notifications', S, () => ({ unread: notify.unread(), items: notify.list(150) }));
    route('POST', '/api/notifications/:id/read', S, (ctx) => { notify.markRead(ctx.params.id === 'all' ? 'all' : Number(ctx.params.id)); return { ok: true }; });

    // -------------------------------------------------- applications
    route('GET', '/api/applications/:id', S, async (ctx) => { const d = data.applicationDetail(await tracker(), idOk(ctx.params.id, 'A'), { sqlite: db }); if (!d) throw new HttpError(404, 'not_found', 'not found'); return { ...d, plan: await executor.plan(ctx.params.id).catch(e => ({ error: e.message })) }; });
    route('GET', '/api/applications/:id/documents', S, async (ctx) => data.documents(await tracker(), idOk(ctx.params.id, 'A')));
    route('POST', '/api/applications/:id/approve', SENS, async (ctx) => { const b = await body(ctx); const r = await actions.approveApplication(idOk(ctx.params.id, 'A'), { expectedHash: b.package_hash }); audit(db, 'approve', ctx.params.id); return r; });
    route('POST', '/api/applications/:id/reject', SENS, async (ctx) => { const b = await body(ctx); const r = await actions.rejectItem(idOk(ctx.params.id, 'A'), { reason: b.reason }); audit(db, 'reject', ctx.params.id); return r; });
    route('POST', '/api/applications/:id/execute', SENS, async (ctx) => { const b = await body(ctx); audit(db, 'execute', ctx.params.id); return executor.executeApplication(idOk(ctx.params.id, 'A'), { packageHash: b.package_hash, confirmations: Array.isArray(b.confirmations) ? b.confirmations.map(String) : [] }); });
    route('POST', '/api/applications/:id/approve-execute', SENS, async (ctx) => {
      const b = await body(ctx); const id = idOk(ctx.params.id, 'A');
      const a = await actions.approveApplication(id, { expectedHash: b.package_hash }); audit(db, 'approve+execute', id);
      const r = await executor.executeApplication(id, { packageHash: a.hash, confirmations: Array.isArray(b.confirmations) ? b.confirmations.map(String) : [] });
      return { approval: a, execution: r };
    });
    route('POST', '/api/applications/:id/submitted-manually', SENS, async (ctx) => { const b = await body(ctx); need(!b.date || /^\d{4}-\d{2}-\d{2}$/.test(b.date), 'date YYYY-MM-DD'); audit(db, 'submitted-manually', ctx.params.id); return executor.recordManual(idOk(ctx.params.id, 'A'), { packageHash: b.package_hash, date: b.date || undefined }); });
    // Mohamed submitted it HIMSELF on the original website (manual-only portals): records the fact, no package approval.
    const markSubmitted = async (ctx, p) => { const b = await body(ctx); need(/^\d{4}-\d{2}-\d{2}$/.test(String(b.date || '')), 'date YYYY-MM-DD'); const id = idOk(ctx.params.id, p); audit(db, 'mark-submitted-manual', id); const r = await actions.recordManualSubmission(id, { date: b.date, evidence: String(b.evidence || '').slice(0, 300) }); notify.emit('execution', `manual:${r.app.app_id}`, `${r.app.app_id}: submitted manually`, `Recorded ${b.date}. Next: employer research and follow-up draft.`, `/applications/${r.app.app_id}`); return r; };
    route('POST', '/api/applications/:id/mark-submitted', SENS, (ctx) => markSubmitted(ctx, 'A'));
    route('POST', '/api/vacancies/:id/mark-submitted', SENS, (ctx) => markSubmitted(ctx, 'V'));
    route('POST', '/api/applications/:id/status', S, async (ctx) => { const b = await body(ctx); return actions.changeStatus(idOk(ctx.params.id, 'A'), { status: String(b.status || ''), reason: String(b.reason || '').slice(0, 500) }); });
    route('POST', '/api/applications/:id/documents', S, async (ctx) => { const b = await body(ctx); need(typeof b.file === 'string', 'file required'); return actions.saveDocument(idOk(ctx.params.id, 'A'), { file: b.file, content: b.content, reason: String(b.reason || '').slice(0, 300) }); });
    route('POST', '/api/applications/:id/revision', S, async (ctx) => {
      const b = await body(ctx); const id = idOk(ctx.params.id, 'A'); need(String(b.instruction || '').trim(), 'instruction required');
      const c = chat.list({ agent: 'application-manager', app_id: id })[0] || chat.create({ agent: 'application-manager', app_id: id, title: `${id} revisions` });
      await actions.historyNote({ item: id, action: 'revision-requested', type: 'application', details: String(b.instruction).slice(0, 500) });
      return { ...chat.send(c.id, `Mohamed asks for a revision of the application package ${id}: ${b.instruction}\nRevise only the files in its outbox folder, keep every fact true to profile/candidate-profile.md and the approved CV, then record each edited draft with "node tools/tracker.mjs revise-draft". Do not approve anything.`), chat_id: c.id };
    });
    route('GET', '/api/cv/structure', S, () => knowledge.cvStructure());
    route('POST', '/api/applications/:id/tailored-cv', S, async (ctx) => {
      const b = await body(ctx); const id = idOk(ctx.params.id, 'A');
      const built = await knowledge.buildTailoredCv(await load(), id, b);
      const r = await actions.useCv(id, { cvVersion: built.name, docRecord: built.doc });
      return { ok: true, cv: built, change: r };
    });
    route('GET', '/api/files', S, (ctx) => {
      const abs = data.readFileSafe(String(q(ctx, 'path') || ''));
      const ext = path.extname(abs).toLowerCase();
      if (ext === '.pdf') { ctx.res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${path.basename(abs).replace(/[^\w.+-]/g, '_')}"`, 'Cache-Control': 'no-store' }); fs.createReadStream(abs).pipe(ctx.res); return { __raw: true }; }
      return { file: relPath(abs), text: fs.readFileSync(abs, 'utf8') };
    });
    route('GET', '/api/diff', S, (ctx) => { const a = data.readFileSafe(String(q(ctx, 'a') || '')), b = data.readFileSafe(String(q(ctx, 'b') || '')); return { a: relPath(a), b: relPath(b), lines: data.diff(fs.readFileSync(a, 'utf8'), fs.readFileSync(b, 'utf8')) }; });

    // -------------------------------------------------- e-mails (follow-ups, replies, outreach)
    route('GET', '/api/emails', S, async () => {
      const t = await tracker();
      const company = (d) => { const a = core.appIdsOf(d).map(x => core.find(t, 'Applications', x)).find(Boolean); return a?.company || null; };
      const emails = t.Outbox.filter(d => core.isListedEmail(d)).map(d => { const st = core.emailState(t, d); return { type: 'email', id: d.draft_id, kind: d.kind, app_id: d.app_id, company: company(d), to: d.to, subject: d.subject, status: d.status, version: d.version, created: d.created, sent_date: d.sent_date || null, state: st.state, ready: st.ready, recipient: st.recipient, recipient_problem: st.recipient_problem, problems: st.problems, research_id: st.research_id, no_recipient: !st.recipient, schedule: scheduler.get(d.draft_id), channel: core.isLinkedInDraft(d) ? 'linkedin' : 'email' }; }).reverse();
      const RS = { 'Research required': 'research_required', 'Research in progress': 'research_in_progress', Blocked: 'blocked', 'Contact found': 'contact_found', Discarded: 'discarded' };
      const research = (t.Contact_Research || []).map(r => ({ type: 'research', id: r.research_id, company: r.company, app_id: r.app_ids, status: r.status, state: RS[r.status] || 'research_required', reason: r.reason || null, alternatives: r.alternatives || null, contact_ids: r.contact_ids || null, draft_ids: r.draft_ids || null, updated: r.updated || r.created })).reverse();
      return { emails, research };
    });
    route('GET', '/api/research/:id', S, async (ctx) => {
      const t = await tracker(); const r = core.find(t, 'Contact_Research', idOk(ctx.params.id, 'R')); if (!r) throw new HttpError(404, 'not_found', 'not found');
      const ids = String(r.contact_ids || '').split(',').map(x => x.trim()).filter(Boolean);
      const contacts = t.Contacts.filter(c => ids.includes(c.contact_id) || (c.company_key && r.company_key && (c.company_key === r.company_key)));
      const apps = String(r.app_ids || '').split(',').map(x => core.find(t, 'Applications', x.trim())).filter(Boolean).map(a => ({ id: a.app_id, title: a.title, status: a.status, applied_date: a.applied_date, channel: a.channel, url: a.url }));
      return { research: r, contacts, applications: apps, history: t.Review_History.filter(h => h.item_id === r.research_id) };
    });
    route('POST', '/api/research/:id/discard', SENS, async (ctx) => { const b = await body(ctx); const id = idOk(ctx.params.id, 'R'); audit(db, 'discard', id); return actions.discard(id, { reason: b.reason }); });
    route('POST', '/api/emails/:id/discard', SENS, async (ctx) => { const b = await body(ctx); const id = idOk(ctx.params.id, 'D'); audit(db, 'discard', id); const r = await actions.discard(id, { reason: b.reason }); dropSchedule(id); return r; });
    route('GET', '/api/emails/:id', S, async (ctx) => {
      const t = await tracker(); const id = idOk(ctx.params.id, 'D'); const d = core.find(t, 'Outbox', id); if (!d) throw new HttpError(404, 'not_found', 'not found');
      const r = readDraft(d.file);
      let attachments = [], attachment_error = null;
      try { attachments = core.draftAttachments(r.meta).map(({ file, sha, size, name, cv }) => ({ file, sha, size, name, cv })); } catch (e) { attachment_error = e.message; }
      const app = d.app_id ? core.find(t, 'Applications', String(d.app_id).split(',')[0].trim()) : null;
      const contacts = app ? t.Contacts.filter(c => String(c.related_app_ids || '').split(',').map(x => x.trim()).includes(app.app_id) || (c.company_key && c.company_key === app.company_key)) : [];
      const state = core.emailState(t, d); const st = executor.selfTestResult();
      const execs = d.kind === 'application-email' && app ? [...executor.list(id), ...executor.list(app.app_id)].sort((x, y) => y.id - x.id) : executor.list(id);
      return { draft: d, meta: r.meta, body: r.body, raw: r.raw, hash: r.hash, attachments, attachment_error, state, from: st?.account || null, application: app && { id: app.app_id, company: app.company, title: app.title, status: app.status, applied_date: app.applied_date, channel: app.channel, url: app.url }, contacts, changed_after_approval: d.status === 'Approved' && r.hash !== d.approved_hash, card: core.card(t, id).text, history: t.Review_History.filter(h => h.item_id === id), executions: execs, application_email: d.kind === 'application-email', linkedin: core.isLinkedInDraft(d) ? { url: core.linkedinUrl(r.meta.linkedin), connect_note: r.meta.connect_note || '' } : null, schedule: scheduler.get(id), no_recipient: core.noRecipient({ to: r.meta.to || d.to }) };
    });
    route('POST', '/api/emails/:id/approve', SENS, async (ctx) => { const b = await body(ctx); const id = idOk(ctx.params.id, 'D'); const x = await appEmailOf(id); if (x) { const a = await approveAppEmail(x, b.hash); audit(db, 'approve', `${x.appId} (via ${id})`); return a; } return actions.approveEmail(id, { expectedHash: b.hash }); });
    route('POST', '/api/emails/:id/reject', SENS, async (ctx) => { const b = await body(ctx); const id = idOk(ctx.params.id, 'D'); const r = await actions.rejectItem(id, { reason: b.reason }); dropSchedule(id); return r; });
    route('POST', '/api/emails/:id/execute', SENS, async (ctx) => { const b = await body(ctx); const id = idOk(ctx.params.id, 'D'); const t0 = await tracker(); const d0 = core.find(t0, 'Outbox', id); if (d0 && core.isLinkedInDraft(d0)) throw new HttpError(409, 'refused', 'JobPilot does not send LinkedIn messages: approve it, copy the text, send it yourself on LinkedIn, then click "Mark as sent".'); const x = await appEmailOf(id); if (x) { const h = approvedAppEmail(x, b.hash); audit(db, 'execute', `${x.appId} (via ${id})`); dropSchedule(id); return executor.executeApplication(x.appId, { packageHash: h }); } audit(db, 'send', id); dropSchedule(id); return executor.executeEmail(id, { hash: b.hash }); });
    route('POST', '/api/emails/:id/approve-execute', SENS, async (ctx) => { const b = await body(ctx); const id = idOk(ctx.params.id, 'D'); const t0 = await tracker(); const d0 = core.find(t0, 'Outbox', id); if (d0 && core.isLinkedInDraft(d0)) throw new HttpError(409, 'refused', 'JobPilot does not send LinkedIn messages: approve it, copy the text, send it yourself on LinkedIn, then click "Mark as sent".'); const x = await appEmailOf(id); if (x) { const a = await approveAppEmail(x, b.hash); audit(db, 'approve+execute', `${x.appId} (via ${id})`); dropSchedule(id); return executor.executeApplication(x.appId, { packageHash: a.hash }); } await actions.approveEmail(id, { expectedHash: b.hash }); audit(db, 'approve+send', id); dropSchedule(id); return executor.executeEmail(id, { hash: b.hash }); });
    // Approve now, send later (Mohamed, 2026-12-08). The approval is recorded now; the send runs at send_at only if the
    // e-mail is still the approved text and still ready.
    route('POST', '/api/emails/:id/approve-schedule', SENS, async (ctx) => { const b = await body(ctx); const id = idOk(ctx.params.id, 'D'); const t0 = await tracker(); const d0 = core.find(t0, 'Outbox', id); if (d0 && core.isLinkedInDraft(d0)) throw new HttpError(409, 'refused', 'JobPilot does not send LinkedIn messages: approve it, copy the text, send it yourself on LinkedIn, then click "Mark as sent".'); need(b.hash, 'missing hash'); const x = await appEmailOf(id); if (x) { const a = await approveAppEmail(x, b.hash); const r = scheduler.schedule(id, { sendAt: b.send_at, hash: a.hash }); audit(db, 'approve+schedule', `${x.appId} (via ${id}) at ${new Date(Number(b.send_at)).toISOString()}`); return r; } await actions.approveEmail(id, { expectedHash: b.hash }); const r = scheduler.schedule(id, { sendAt: b.send_at, hash: b.hash }); audit(db, 'approve+schedule', `${id} at ${new Date(Number(b.send_at)).toISOString()}`); return r; });
    route('POST', '/api/emails/:id/schedule', SENS, async (ctx) => { const b = await body(ctx); const id = idOk(ctx.params.id, 'D'); const t0 = await tracker(); const d0 = core.find(t0, 'Outbox', id); if (d0 && core.isLinkedInDraft(d0)) throw new HttpError(409, 'refused', 'JobPilot does not send LinkedIn messages: approve it, copy the text, send it yourself on LinkedIn, then click "Mark as sent".'); const x = await appEmailOf(id); if (x) { const h = approvedAppEmail(x, b.hash); const r = scheduler.schedule(id, { sendAt: b.send_at, hash: h }); audit(db, 'schedule', `${x.appId} (via ${id}) at ${new Date(Number(b.send_at)).toISOString()}`); return r; } const t = await tracker(); const d = core.find(t, 'Outbox', id); if (!d) throw new HttpError(404, 'not_found', 'not found'); if (d.status !== 'Approved' || d.approved_hash !== b.hash) throw new HttpError(409, 'refused', 'Approve this exact version first.'); const r = scheduler.schedule(id, { sendAt: b.send_at, hash: b.hash }); audit(db, 'schedule', `${id} at ${new Date(Number(b.send_at)).toISOString()}`); return r; });
    // 2026-12-12: LinkedIn message to the recruiter (prepared at once from the pasted profile; sent by Mohamed himself)
    route('POST', '/api/applications/:id/linkedin-message', S, async (ctx) => { const b = await body(ctx); const id = idOk(ctx.params.id, 'A'); need(typeof b.url === 'string' && b.url.length < 300, 'url required'); audit(db, 'linkedin-prepare', id); return actions.prepareLinkedIn(id, { url: b.url, name: String(b.name || ''), reason: String(b.reason || '').slice(0, 200), style: b.referral ? 'referral' : 'recruiter' }); });
    route('POST', '/api/emails/:id/mark-sent', SENS, async (ctx) => { const b = await body(ctx); const id = idOk(ctx.params.id, 'D'); need(!b.date || /^d{4}-d{2}-d{2}$/.test(b.date), 'date YYYY-MM-DD'); audit(db, 'linkedin-sent', id); return actions.markLinkedInSent(id, { date: b.date || undefined, expectedHash: String(b.hash || '') }); });
    // 2026-12-09: remove a send stuck in the Outlook Outbox (never sent); the draft stays Approved and can be scheduled again
    route('POST', '/api/emails/:id/withdraw', S, async (ctx) => { const id = idOk(ctx.params.id, 'D'); audit(db, 'withdraw-outbox', id); const r = await executor.withdraw(id); if (r.result === 'withdrawn') scheduler.release(id); return { ...r, schedule: scheduler.get(id) }; });
    route('POST', '/api/emails/:id/schedule/cancel', S, async (ctx) => { const id = idOk(ctx.params.id, 'D'); audit(db, 'schedule-cancel', id); return scheduler.cancel(id); });
    route('POST', '/api/emails/:id/content', S, async (ctx) => { const b = await body(ctx); const t = await tracker(); const d = core.find(t, 'Outbox', idOk(ctx.params.id, 'D')); if (!d) throw new HttpError(404, 'not_found', 'not found'); const r = await actions.saveDocument(d.draft_id, { file: d.file, content: b.content, reason: b.reason }); if (!r?.unchanged) dropSchedule(d.draft_id); return r; });

    // -------------------------------------------------- discovery
    route('GET', '/api/discovery', S, async () => data.discovery(await tracker(), { minFit: Number(getSettings(db).general.min_fit_notify || 70) }));
    route('POST', '/api/vacancies/:id/decide', SENS, async (ctx) => {
      const b = await body(ctx); const id = idOk(ctx.params.id, 'V'); need(['approved', 'rejected'].includes(b.decision), 'decision approved|rejected');
      if (b.decision === 'rejected') return actions.rejectItem(id, { reason: b.reason });
      const r = await actions.decideVacancy(id);
      // Start the Application Manager now (Mohamed, 2026-12-08): before, the approval waited for a run that never came.
      let prepare = { started: false, at: Date.now() };
      if (!cfg.noBackground) { try { await agents.runNow('JobSearch-PrepareApplications'); prepare.started = true; } catch (e) { prepare.error = e.message; logger.error(e); } }
      prep.watch(id, prepare.at, prepare.started ? null : (prepare.error || 'unknown error'));
      audit(db, 'prepare-application', id);
      return { ...r, prepare };
    });

    // Retry: start the Application Manager again for an approved vacancy that has no application yet.
    route('POST', '/api/vacancies/:id/prepare', S, async (ctx) => { const id = idOk(ctx.params.id, 'V'); const t = await tracker(); const v = core.find(t, 'Vacancies', id); if (!v) throw new HttpError(404, 'not_found', 'not found'); if (v.status !== 'Approved' || t.Applications.some(a => a.vacancy_id === id)) throw new HttpError(409, 'refused', 'Only an approved vacancy without an application can be prepared.'); const at = Date.now(); try { await agents.runNow('JobSearch-PrepareApplications'); } catch (e) { prep.watch(id, at, e.message); throw new HttpError(502, 'refused', `The Application Manager could not start: ${e.message}. Register the task: scheduler\\register-tasks.ps1`); } prep.watch(id, at); audit(db, 'prepare-retry', id); return { ok: true, started: true, at }; });
    // Where the preparation of an approved vacancy stands (polled by Job Discovery to open the application when ready).
    route('GET', '/api/vacancies/:id/prepare-status', S, async (ctx) => { const id = idOk(ctx.params.id, 'V'); const since = Number(q(ctx, 'since')) || null; return prep.status(await tracker(), id, since); });

    // -------------------------------------------------- agents + chats
    route('GET', '/api/agents', S, async () => ({ agents: await agents.overview(), tasks: await agents.scheduledTasks(), chats_running: chat.busy() }));
    route('GET', '/api/agents/runs', S, () => ({ runs: agents.runs(80), summaries: agents.summaries() }));
    route('GET', '/api/agents/run-log', S, (ctx) => agents.runLog(String(q(ctx, 'file') || '')));
    route('POST', '/api/agents/tasks/:name/run', S, async (ctx) => { need(TASKS[ctx.params.name], 'unknown task'); audit(db, 'run-now', ctx.params.name); return agents.runNow(ctx.params.name); });
    route('GET', '/api/agents/usage', S, (ctx) => agents.usage(Math.min(90, Number(q(ctx, 'days')) || 30)));
    route('GET', '/api/agents/herdr', S, () => agents.herdr());
    route('POST', '/api/agents/herdr/:template/open', S, (ctx) => agents.openInHerdr(ctx.params.template));
    route('GET', '/api/chats', S, (ctx) => ({ chats: chat.list({ agent: q(ctx, 'agent') || undefined, app_id: q(ctx, 'app_id') || undefined }), agents: AGENT_NAMES }));
    route('POST', '/api/chats', S, async (ctx) => { const b = await body(ctx); return chat.create({ agent: String(b.agent || ''), app_id: b.app_id || null, title: b.title ? String(b.title).slice(0, 100) : null }); });
    route('GET', '/api/chats/:id', S, (ctx) => chat.get(Number(ctx.params.id)));
    route('POST', '/api/chats/:id/messages', S, async (ctx) => { const b = await body(ctx); return chat.send(Number(ctx.params.id), b.text); });
    route('POST', '/api/chats/:id/cancel', S, (ctx) => chat.cancel(Number(ctx.params.id)));

    // -------------------------------------------------- interviews
    route('GET', '/api/interviews', S, () => ({ upcoming: data.upcomingInterviews(db, 60), all: db.prepare('SELECT * FROM interviews ORDER BY starts_at DESC LIMIT 300').all() }));
    route('POST', '/api/interviews', S, async (ctx) => {
      const b = await body(ctx); const r = data.saveInterview(db, await tracker(), b);
      await actions.logInteraction({ app_id: b.app_id, type: 'interview', direction: 'in', summary: `Interview round ${b.round || 1} (${b.type}) scheduled for ${b.local_time} ${b.tz || 'Europe/Rome'}${b.contact ? ` with ${b.contact}` : ''}`, origin: 'jobpilot' });
      return { ok: true, ...r };
    });
    route('POST', '/api/interviews/:id', S, async (ctx) => {
      const b = await body(ctx); const r = data.saveInterview(db, await tracker(), b, Number(ctx.params.id));
      if (r.moved || b.status !== r.previous.status) await actions.logInteraction({ app_id: b.app_id, type: 'interview', direction: 'in', summary: `Interview round ${b.round || 1}: ${b.status}${r.moved ? `, now ${b.local_time} ${b.tz || 'Europe/Rome'}` : ''}`, origin: 'jobpilot' });
      return { ok: true, id: r.id };
    });

    // -------------------------------------------------- statistics
    route('GET', '/api/statistics', S, async (ctx) => { const f = q(ctx, 'from'), t = q(ctx, 'to'); need((!f || /^\d{4}-\d{2}-\d{2}$/.test(f)) && (!t || /^\d{4}-\d{2}-\d{2}$/.test(t)), 'dates YYYY-MM-DD'); return data.statistics(await tracker(), { from: f, to: t, sqlite: db }); });

    // -------------------------------------------------- answer bank + learned preferences
    route('GET', '/api/answers', S, async () => { await knowledge.seedAnswers(db); return { answers: knowledge.listAnswers(db) }; });
    route('POST', '/api/answers', S, async (ctx) => knowledge.saveAnswer(db, await body(ctx)));
    route('POST', '/api/answers/:id', S, async (ctx) => knowledge.saveAnswer(db, await body(ctx), Number(ctx.params.id)));
    route('POST', '/api/answers/:id/delete', S, (ctx) => knowledge.deleteAnswer(db, Number(ctx.params.id)));
    route('GET', '/api/proposals', S, () => ({ proposals: knowledge.listProposals(db), preferences: JSON.parse(fs.readFileSync(path.join(root, 'profile', 'preferences.json'), 'utf8')) }));
    route('POST', '/api/proposals/generate', S, async () => knowledge.generateProposals(db, await load()));
    route('POST', '/api/proposals/:id/decide', SENS, async (ctx) => { const b = await body(ctx); need(['approved', 'rejected'].includes(b.decision), 'decision'); return knowledge.decideProposal(db, Number(ctx.params.id), b.decision); });

    // -------------------------------------------------- Outlook / mail
    route('GET', '/api/outlook/status', S, async () => ({ status: await bridge('status'), self_test: executor.selfTestResult(), last_sync: getMeta(db, 'mail_last_sync'), settings: getSettings(db).outlook }));
    route('POST', '/api/outlook/folders', S, () => bridge('ensure-folders'));
    route('POST', '/api/outlook/self-test', S, () => executor.selfTest());
    route('GET', '/api/mail', S, (ctx) => ({ messages: mailList(db, { folder: q(ctx, 'folder') || null }) }));
    route('POST', '/api/mail/sync', S, () => syncMail({ db, tracker, notify, logger, force: true }));
    route('POST', '/api/mail/assign', S, async (ctx) => { const b = await body(ctx); return assignMail(db, String(b.message_id || ''), idOk(String(b.app_id || ''), 'A'), tracker); });

    // -------------------------------------------------- settings, platforms, accounts
    route('GET', '/api/settings', S, () => getSettings(db));
    route('POST', '/api/settings', S, async (ctx) => saveSettings(db, await body(ctx)));
    route('GET', '/api/platforms', S, () => ({ platforms: PLATFORMS.filter(p => !p.test || process.env.JOBPILOT_TEST_PORTAL === '1').map(p => ({ id: p.id, name: p.name, automation: p.automation, reason: p.reason, login_url: LOGIN_URLS[p.id] || null })), browser_profile: relPath(path.join(cfg.dataDir, 'browser-profile')) }));
    route('POST', '/api/accounts/:id/open', S, async (ctx) => { const u = LOGIN_URLS[ctx.params.id]; need(u, 'unknown platform'); await openTab(cfg, u); return { ok: true, note: 'Sign in in the Edge window that opened (JobPilot profile). JobPilot does not see or store your password.' }; });

    // -------------------------------------------------- backups / recovery
    route('GET', '/api/backups', S, () => ({ ...recovery.overview(), recovery_steps: recovery.RECOVERY_STEPS }));
    route('POST', '/api/backups', S, async (ctx) => { const b = await body(ctx); audit(db, 'backup', b.reason || ''); return recovery.createManual(String(b.reason || 'manual-jobpilot')); });
    route('POST', '/api/backups/verify', S, async (ctx) => { const b = await body(ctx); return recovery.verify(b.kind, String(b.name || '')); });
    route('POST', '/api/backups/test-restore', S, async (ctx) => { const b = await body(ctx); return recovery.testRestore(String(b.name || '')); });
    route('POST', '/api/backups/restore', SENS, async (ctx) => { const b = await body(ctx); audit(db, 'restore', b.name); return recovery.restore(String(b.name || ''), String(b.phrase || '')); });
    route('POST', '/api/backups/delete', SENS, async (ctx) => { const b = await body(ctx); audit(db, 'delete-backup', b.name); return recovery.deleteBackup(b.kind === 'snapshot' ? 'snapshot' : 'tracker', String(b.name || ''), String(b.phrase || '')); });

    // -------------------------------------------------- Windows integration status
    route('GET', '/api/system/windows', S, () => windowsStatus(root));
  }
  return { routes, stop: () => timers.forEach(t => { clearTimeout(t); clearInterval(t); }), tick, notify, executor, chat, agents, scheduler, prep };
}

function windowsStatus(root) {
  return new Promise((resolve) => execFile('powershell.exe', ['-NoProfile', '-Command', "$t = Get-ScheduledTask -TaskPath '\\JobSearch\\' -TaskName 'JobSearch-JobPilot' -ErrorAction SilentlyContinue; $d = [Environment]::GetFolderPath('Desktop'); [pscustomobject]@{ startup_task = [bool]$t; startup_state = if ($t) { [string]$t.State } else { $null }; shortcut = (Test-Path (Join-Path $d 'JobPilot.lnk')) } | ConvertTo-Json"], { windowsHide: true, timeout: 30000 }, (err, out) => {
    let j = {}; try { j = JSON.parse(out); } catch { /* ignore */ }
    resolve({ ...j, install: 'powershell -NoProfile -ExecutionPolicy Bypass -File jobpilot\\jobpilot.ps1 install', supervisor_log: relPath(path.join(root, 'logs', 'jobpilot', 'supervisor.log')) });
  }));
}
