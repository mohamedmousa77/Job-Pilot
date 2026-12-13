// Approve & Execute. Mohamed's click in JobPilot is the final authorization for ONE application or ONE email.
// Before acting, the server re-reads the tracker and the files and re-checks the approval hash (C2); it refuses if
// anything changed. The tracker is updated ONLY after the provider confirmed the action (evidence). Failed, blocked
// or uncertain runs are recorded as such and never reported as success.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { load, readDraft, resolvePath, relPath } from '../../tools/lib/store.mjs';
import * as core from '../../tools/lib/review-core.mjs';
import * as actions from './actions.mjs';
import { ActionError } from './actions.mjs';
import { bridge } from './outlook.mjs';
import { platformFor, ADAPTERS, parseAnswers } from './portals.mjs';
import { openTab, CAPTCHA_PROBE } from './browser.mjs';
import { getMeta, setMeta } from './db.mjs';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const running = new Set();

export function createExecutor({ db, cfg, notify, logger }) {
  const evidenceDir = path.join(cfg.dataDir, 'evidence');
  const start = (item_id, kind, method, package_hash) => Number(db.prepare('INSERT INTO executions (item_id, kind, method, package_hash, started) VALUES (?,?,?,?,?)').run(item_id, kind, method, package_hash || null, Date.now()).lastInsertRowid);
  const finish = (id, result, { evidence = null, error = null, recorded = false } = {}) => db.prepare('UPDATE executions SET result = ?, finished = ?, evidence = ?, error = ?, tracker_recorded = ? WHERE id = ?').run(result, Date.now(), evidence ? JSON.stringify(evidence) : null, error, recorded ? 1 : 0, id);
  const list = (itemId) => db.prepare('SELECT * FROM executions WHERE item_id = ? ORDER BY id DESC').all(itemId).map(r => ({ ...r, evidence: r.evidence ? JSON.parse(r.evidence) : null }));

  function guardOnce(itemId) {
    if (running.has(itemId)) throw new ActionError(`${itemId} is already being executed.`);
    const done = db.prepare("SELECT id, result FROM executions WHERE item_id = ? AND (result = 'success' OR result = 'uncertain' OR (result = 'running' AND finished IS NULL))").get(itemId);
    if (done) throw new ActionError(done.result === 'uncertain' ? `${itemId}: execution #${done.id} is not confirmed yet. It will not be sent again until its result is known.` : `${itemId} was already executed (execution #${done.id}). It will not be sent or submitted twice.`);
  }

  // What will happen if Mohamed clicks Approve & Execute (shown before the click).
  async function plan(appId) {
    const t = await load();
    const a = core.find(t, 'Applications', appId); if (!a) throw new ActionError(`${appId} not found`, {}, 404);
    const mail = t.Outbox.find(x => x.app_id === appId && x.kind === 'application-email' && ['Awaiting approval', 'Approved'].includes(x.status));
    if (mail) { const to = readDraft(mail.file).meta.to || mail.to; if (!core.noRecipient({ to })) return { method: 'email', automation: 'supported', to, platform: { id: 'email', name: 'E-mail (Gmail via classic Outlook)' } }; }
    const p = platformFor(a.url);
    const adapter = p.automation === 'supported' ? ADAPTERS[p.id] : null;
    return { method: adapter ? `portal:${p.id}` : 'manual', automation: adapter ? 'supported' : 'manual', platform: { id: p.id, name: p.name, reason: p.reason }, declarations: adapter?.declarations || [], url: a.url };
  }

  async function executeApplication(appId, { packageHash, confirmations = [] }) {
    guardOnce(appId);
    running.add(appId);
    try {
      const t = await load();
      const st = core.approvalStatus(t, appId);
      if (!st.valid) throw new ActionError(`Not executed: ${st.reason}.`, st);
      if (!packageHash || packageHash !== st.hash) throw new ActionError('Not executed: the package you approved is not the package on disk now. Review it again.', { current_hash: st.hash });
      const p = await plan(appId);
      const a = core.find(t, 'Applications', appId);
      const pkg = core.packageContents(t, appId);
      const cv = pkg.parts.find(x => x.role.startsWith('cv '));
      if (p.method === 'email') return await sendApplicationEmail(t, a, pkg, cv, st.hash);
      if (p.method === 'manual') {
        const id = start(appId, 'application', 'manual', st.hash);
        const ev = { platform: p.platform, url: a.url, note: 'Automated submission is not permitted or not supported here. Submit it yourself, then click "I submitted it".' };
        finish(id, 'manual_required', { evidence: ev });
        let opened = false;
        try { if (a.url) { await openTab(cfg, a.url); opened = true; } } catch (e) { logger?.error?.(e); }
        await actions.recordExecutionProblem(appId, { result: 'manual-required', error: `${p.platform.name}: ${p.platform.reason}` });
        notify?.emit('execution', `exec:${id}`, `${appId}: submit it yourself`, `${p.platform.name}: automated submission not permitted/supported. The approved package is ready.`, `/applications/${appId}`);
        return { ok: true, execution_id: id, result: 'manual_required', platform: p.platform, opened_in_browser: opened };
      }
      return await submitOnPortal(t, a, pkg, cv, st.hash, p.platform.id, confirmations);
    } finally { running.delete(appId); }
  }

  async function sendApplicationEmail(t, a, pkg, cv, hash) {
    const d = t.Outbox.find(x => x.app_id === a.app_id && x.kind === 'application-email' && x.status === 'Approved');
    if (!d) throw new ActionError('The application e-mail is not approved.');
    const r = await sendDraft(d, { attachments: cv ? [resolvePath(cv.file)] : [], hash, itemId: a.app_id, kind: 'application' });
    if (r.result === 'success') {
      await actions.recordSubmission(a.app_id, { channel: 'email', evidence: r.evidence });
      finish(r.execution_id, 'success', { evidence: r.evidence, recorded: true });
    }
    return r;
  }

  // Send ONE approved draft through Outlook and confirm it in the Sent folder.
  async function sendDraft(d, { attachments = [], hash, itemId, kind }) {
    const { meta, body, hash: h } = readDraft(d.file);
    if (h !== d.approved_hash) throw new ActionError(`${d.draft_id} changed after approval; approve it again.`);
    const to = meta.to || d.to; const subject = meta.subject || d.subject;
    if (core.noRecipient({ to })) throw new ActionError('No recipient known for this e-mail.');
    if (kind === 'email') { const st = core.emailState(await load(), d); if (st.problems.length) throw new ActionError(`Not sent: ${st.problems.join('; ')}`); }
    // attachments named in the draft header (approved CVs / outbox files, fingerprinted): refused if changed or missing
    let named;
    try { named = core.draftAttachments(meta).map(x => x.abs); } catch (e) { throw new ActionError(e.message); }
    attachments = [...new Set([...attachments, ...named])];
    // 2026-12-12: the same file under two names (application CV + the CV named in the e-mail) is attached once
    { const seen = new Set(); attachments = attachments.filter(f => { let h = f; try { h = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch { /* missing: let Outlook report it */ } if (seen.has(h)) return false; seen.add(h); return true; }); }
    // never a second follow-up of the same kind to the same application
    if (kind === 'email' && d.app_id && /^followup/.test(d.kind)) {
      const t = await load();
      const dup = t.Outbox.find(x => x.draft_id !== d.draft_id && x.app_id === d.app_id && x.kind === d.kind && x.status === 'Sent by user');
      if (dup) throw new ActionError(`A ${d.kind} for ${d.app_id} was already sent (${dup.draft_id}, ${dup.sent_date}). JobPilot does not send duplicate follow-ups.`);
    }
    const id = start(itemId, kind, 'email', hash || h);
    const jobpilotId = `JP-${id}-${d.draft_id}-${crypto.randomBytes(3).toString('hex')}`;
    const sent = await bridge('send', { to, subject, body, attachments, jobpilot_id: jobpilotId });
    if (!sent.ok) {
      finish(id, 'failed', { error: sent.message || sent.error });
      await actions.recordExecutionProblem(itemId, { result: 'failed', error: sent.message || sent.error });
      notify?.emit('execution', `exec:${id}`, `${itemId}: sending FAILED`, sent.message || sent.error, linkFor(itemId));
      return { ok: false, execution_id: id, result: 'failed', error: sent.message || sent.error };
    }
    const pending = { draft_id: d.draft_id, to, subject, queued_at: sent.queued_at, jobpilot_id: jobpilotId, account: sent.account, attachments: attachments.map(f => relPath(f)) };
    db.prepare('UPDATE executions SET evidence = ? WHERE id = ?').run(JSON.stringify(pending), id);
    const conf = await confirmSent(pending, cfg.confirmTries ?? 12);
    if (conf?.confirmed) {
      const evidence = { ...pending, sent_on: conf.sent_on, message_id: conf.message_id, sent_folder: conf.folder, copied_to_sent_applications: conf.copied_to_sent_applications };
      db.prepare("INSERT OR IGNORE INTO mail_index (message_id, folder, direction, from_addr, to_addr, subject, received, app_id, match_reason, first_seen) VALUES (?,?,?,?,?,?,?,?,?,?)").run(conf.message_id || jobpilotId, 'Sent Applications', 'out', sent.account, to, subject, conf.sent_on, String(d.app_id || '').split(',')[0] || null, `sent by JobPilot (${d.draft_id})`, Date.now());
      if (kind === 'email') { await actions.recordSent(d.draft_id, { evidence }); finish(id, 'success', { evidence, recorded: true }); }
      else finish(id, 'success', { evidence });
      notify?.emit('execution', `exec:${id}`, `${itemId}: sent`, `${subject} → ${to} (confirmed in Sent Mail ${conf.sent_on})`, linkFor(itemId));
      return { ok: true, execution_id: id, result: 'success', evidence };
    }
    finish(id, 'uncertain', { evidence: pending, error: 'Outlook accepted the message, but it is not in the Sent folder yet. JobPilot keeps checking; it is NOT recorded as sent until confirmed.' });
    await actions.recordExecutionProblem(itemId, { result: 'uncertain', error: 'queued in Outlook, not yet confirmed in Sent Mail', evidence: pending });
    notify?.emit('execution', `exec:${id}`, `${itemId}: not confirmed yet`, 'Outlook accepted the e-mail but it is not in Sent Mail yet. Check that Outlook is online.', linkFor(itemId));
    return { ok: true, execution_id: id, result: 'uncertain', evidence: pending };
  }
  async function confirmSent(p, tries) {
    for (let i = 0; i < tries; i++) {
      await sleep(i === 0 ? (cfg.confirmFirstMs ?? 3000) : (cfg.confirmIntervalMs ?? 10000));
      const c = await bridge('confirm-sent', { subject: p.subject, queued_at: p.queued_at, jobpilot_id: p.jobpilot_id, copy_to_sent_applications: true });
      if (c.ok && c.confirmed) return c;
    }
    return null;
  }
  // Later checks of "uncertain" sends (called by the background loop).
  async function reconcile() {
    const rows = db.prepare("SELECT * FROM executions WHERE result = 'uncertain' AND method = 'email' AND started > ?").all(Date.now() - 48 * 3600000);
    for (const r of rows) {
      const p = JSON.parse(r.evidence || '{}'); if (!p.subject) continue;
      const c = await bridge('confirm-sent', { subject: p.subject, queued_at: p.queued_at, jobpilot_id: p.jobpilot_id, copy_to_sent_applications: true });
      if (!c.ok || !c.confirmed) continue;
      const evidence = { ...p, sent_on: c.sent_on, message_id: c.message_id, sent_folder: c.folder, confirmed_later: true };
      try {
        if (r.kind === 'email') await actions.recordSent(p.draft_id, { evidence, date: String(c.sent_on || '').slice(0, 10) || undefined });   // the real send date, not the day it was confirmed
        else await actions.recordSubmission(r.item_id, { channel: 'email', evidence });
        finish(r.id, 'success', { evidence, recorded: true });
        notify?.emit('execution', `exec:${r.id}:ok`, `${r.item_id}: sent (confirmed)`, `${p.subject} → ${p.to}`, linkFor(r.item_id));
      } catch (e) { logger?.error?.(e); }
    }
  }

  // Scheduled sends (2026-12-11): an application e-mail is sent as its application (records the submission).
  async function executeDraft(draftId, { hash }) {
    const t = await load(); const d = core.find(t, 'Outbox', draftId);
    if (d && d.kind === 'application-email') return executeApplication(String(d.app_id || '').split(',')[0].trim(), { packageHash: hash });
    return executeEmail(draftId, { hash });
  }
  // Mohamed, 2026-12-09: "Remove them from outlook then schedule them". An e-mail handed to Outlook that never left the
  // Outbox ("uncertain") is removed from the Outbox; the execution becomes "failed" with evidence.withdrawn (NOT sent; the table's CHECK allows no new result) and the draft stays
  // Approved, so it can be sent or scheduled again. If it turns out to be in Sent Mail, it is recorded as sent instead.
  async function withdraw(draftId) {
    if (running.has(draftId)) throw new ActionError(`${draftId} is being sent right now.`);
    const t0 = await load(); const dd = core.find(t0, 'Outbox', draftId);
    const ids = [draftId, ...(dd && dd.kind === 'application-email' ? [String(dd.app_id || '').split(',')[0].trim()] : [])];
    const r = db.prepare(`SELECT * FROM executions WHERE item_id IN (${ids.map(() => '?').join(',')}) AND result = 'uncertain' AND method = 'email' ORDER BY id DESC`).get(...ids);
    if (!r) throw new ActionError(`${draftId} has no unconfirmed send waiting in Outlook.`, {}, 404);
    const p = JSON.parse(r.evidence || '{}');
    if (!p.jobpilot_id) throw new ActionError(`Execution #${r.id} has no JobPilot id; remove it from the Outlook Outbox yourself.`);
    const w = await bridge('withdraw-outbox', { jobpilot_id: p.jobpilot_id });
    if (!w.ok) throw new ActionError(`Not removed: ${w.message || w.error}`);
    if (w.in_sent) { await reconcile(); return { ok: true, result: 'already_sent', sent_on: w.sent_on, execution_id: r.id }; }
    if (!w.removed) throw new ActionError(`${draftId} was not found in the Outlook Outbox or in Sent Mail. Check Outlook before sending it again.`);
    finish(r.id, 'failed', { evidence: { ...p, withdrawn: true, withdrawn_at: new Date().toISOString(), outbox_created: w.created }, error: 'Removed from the Outlook Outbox on request: NOT sent.' });
    await actions.recordExecutionProblem(draftId, { result: 'withdrawn', error: `execution #${r.id} removed from the Outlook Outbox (never sent); the draft stays Approved` });
    return { ok: true, result: 'withdrawn', execution_id: r.id };
  }

  async function submitOnPortal(t, a, pkg, cv, hash, platformId, confirmations) {
    const ad = ADAPTERS[platformId];
    const id = start(a.app_id, 'application', `portal:${platformId}`, hash);
    const shot = (n) => path.join(evidenceDir, `exec-${id}-${n}.png`);
    const fail = async (result, error, extra = {}) => {
      finish(id, result, { error, evidence: extra });
      await actions.recordExecutionProblem(a.app_id, { result, error, evidence: extra });
      notify?.emit('execution', `exec:${id}`, `${a.app_id}: ${result.toUpperCase()}`, error, `/applications/${a.app_id}`);
      return { ok: result !== 'failed', execution_id: id, result, error, evidence: extra };
    };
    const dir = pkg.parts.find(p => /^answers$/.test(p.role));
    const { answers, missing } = parseAnswers(dir?.file);
    const letterPart = pkg.parts.find(p => p.role.startsWith('cover-letter'));
    const letter = letterPart ? readDraft(letterPart.file).body : '';
    const values = [];
    for (const f of ad.fields) {
      let v = null;
      if (f.source === 'letter') v = letter || null;
      else { for (const k of f.answer) if (answers[k]) { v = answers[k]; break; } }
      if (!v && !f.optional) return fail('blocked', `Missing approved answer for "${(f.answer || [f.source]).join(' / ')}" (${missing.length ? `missing in answers.md: ${missing.join(', ')}` : 'not in answers.md'}). Nothing was submitted.`);
      values.push([f, v]);
    }
    for (const dcl of ad.declarations) if (!confirmations.includes(dcl.id)) return fail('blocked', `Declaration not confirmed by you: "${dcl.label}". Nothing was submitted.`);
    let tab;
    try {
      tab = await openTab(cfg, a.url);
      if (await tab.eval(CAPTCHA_PROBE)) { await tab.screenshot(shot('captcha')); return fail('blocked', 'The page shows a CAPTCHA / bot check. JobPilot does not bypass it: complete it yourself or submit manually.', { screenshot: relPath(shot('captcha')) }); }
      if (ad.loggedOut && await tab.exists(ad.loggedOut)) { await tab.screenshot(shot('login')); return fail('blocked', 'Not signed in to the portal in the JobPilot browser. Sign in once (Settings > Accounts), then execute again.', { screenshot: relPath(shot('login')) }); }
      for (const [f, v] of values) { if (v === null) continue; if (!(await tab.fill(f.selector, v))) return fail('failed', `Form field not found: ${f.selector}. The form may have changed; nothing was submitted.`); }
      if (ad.file) { if (!cv) return fail('blocked', 'No CV file in the approved package.'); if (!(await tab.setFile(ad.file.selector, resolvePath(cv.file)))) return fail('failed', 'CV upload field not found; nothing was submitted.'); }
      for (const dcl of ad.declarations) await tab.check(dcl.selector);
      await tab.screenshot(shot('filled'));
      // Last check right before the irreversible click: nothing changed on disk since the approval.
      const again = core.approvalStatus(await load(), a.app_id);
      if (!again.valid || again.hash !== hash) return fail('blocked', 'The package changed during execution; nothing was submitted.');
      await tab.click(ad.submit);
      const ok = await tab.waitFor(ad.confirmation.selector, 30000);
      const txt = ok ? await tab.text(ad.confirmation.selector) : await tab.text('body');
      await tab.screenshot(shot('result'));
      const receipt = ok ? (txt.match(ad.confirmation.pattern) || [null])[0] : null;
      if (!ok || !receipt) return fail('uncertain', 'Submit was clicked but no confirmation/receipt appeared. NOT recorded as submitted: check the portal.', { screenshot: relPath(shot('result')), page_text: String(txt).slice(0, 500), url: await tab.url() });
      const evidence = { platform: platformId, receipt, confirmation_text: txt.slice(0, 500), url: await tab.url(), screenshots: [relPath(shot('filled')), relPath(shot('result'))], fields: values.map(([f]) => f.selector), declarations_confirmed: confirmations };
      await actions.recordSubmission(a.app_id, { channel: platformId, evidence });
      finish(id, 'success', { evidence, recorded: true });
      notify?.emit('execution', `exec:${id}`, `${a.app_id}: submitted`, `Receipt ${receipt}`, `/applications/${a.app_id}`);
      return { ok: true, execution_id: id, result: 'success', evidence };
    } catch (e) {
      return fail('failed', `Execution error: ${e.message}. Check the portal before trying again.`);
    } finally { try { await tab?.close(); } catch { /* ignore */ } }
  }

  async function executeEmail(draftId, { hash }) {
    guardOnce(draftId);
    running.add(draftId);
    try {
      const t = await load();
      const d = core.find(t, 'Outbox', draftId); if (!d) throw new ActionError(`${draftId} not found`, {}, 404);
      if (['cover-letter', 'application-email'].includes(d.kind)) throw new ActionError('This is part of an application: use Approve & Execute on the application.');
      if (core.isLinkedInDraft(d)) throw new ActionError('JobPilot does not send LinkedIn messages: copy the approved text, send it yourself on LinkedIn, then click "Mark as sent".');
      if (d.status !== 'Approved') throw new ActionError(`${draftId} is ${d.status}; it must be approved first.`);
      if (!hash || hash !== d.approved_hash) throw new ActionError('The e-mail you approved is not the e-mail on disk now. Review it again.');
      return await sendDraft(d, { hash, itemId: draftId, kind: 'email' });
    } finally { running.delete(draftId); }
  }

  // Self-test with Mohamed's OWN address (required before real employer e-mails).
  async function selfTest() {
    const st = await bridge('status');
    if (!st.ok) return { ok: false, step: 'status', error: st.message };
    const subject = `[JobPilot self-test] ${new Date().toISOString().slice(0, 16).replace('T', ' ')} ${crypto.randomBytes(3).toString('hex')}`;
    const jobpilotId = `JP-SELFTEST-${crypto.randomBytes(4).toString('hex')}`;
    const s = await bridge('send', { to: st.account, subject, body: 'Test message sent by JobPilot to your own address, to check sending and receiving through classic Outlook. No action needed; you can delete it.', jobpilot_id: jobpilotId });
    if (!s.ok) return save({ ok: false, step: 'send', error: s.message });
    const c = await confirmSent({ subject, queued_at: s.queued_at, jobpilot_id: jobpilotId }, 12);
    if (!c) return save({ ok: false, step: 'confirm-sent', error: 'Not found in Sent Mail after 2 minutes', subject });
    let r = null;
    for (let i = 0; i < 18 && !(r?.found); i++) { await sleep(10000); r = await bridge('find-test', { subject }); }
    return save({ ok: !!r?.found, step: r?.found ? 'done' : 'receive', subject, account: st.account, sent_on: c.sent_on, message_id: c.message_id, received_in: r?.moved_to || (r?.already_in_job_search ? 'Job Search/Inbox' : null), error: r?.found ? null : 'Not received within 3 minutes' });
    function save(x) { setMeta(db, 'outlook_selftest', JSON.stringify({ ...x, at: new Date().toISOString() })); return x; }
  }
  const selfTestResult = () => { try { return JSON.parse(getMeta(db, 'outlook_selftest') || 'null'); } catch { return null; } };

  return { plan, executeApplication, executeEmail, executeDraft, reconcile, withdraw, selfTest, selfTestResult, list, recordManual: async (appId, { packageHash, date }) => {
    const t = await load(); const st = core.approvalStatus(t, appId);
    if (!st.valid) throw new ActionError(`Cannot record: ${st.reason}.`);
    if (packageHash !== st.hash) throw new ActionError('The package changed since you opened it.');
    const id = start(appId, 'application', 'manual-confirmed', st.hash);
    const r = await actions.recordSubmission(appId, { manual: true, date, channel: platformFor(core.find(t, 'Applications', appId).url).id, evidence: { confirmed_by: 'Mohamed in JobPilot', date } });
    finish(id, 'success', { evidence: { confirmed_by: 'Mohamed', date }, recorded: true });
    return r;
  } };
}
const linkFor = (id) => (id.startsWith('A-') ? `/applications/${id}` : `/emails/${id}`);
