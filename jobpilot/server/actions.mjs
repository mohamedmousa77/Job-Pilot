// Tracker WRITES made from JobPilot. Every write goes through the EXISTING code: store.transact (lock + daily backup
// + atomic save) and review-core (decide / reviseDraft / markSent / markSubmitted, with the C2 package-hash gate and
// the C3 pre-change backups). One item per call: there is no bulk approval anywhere.
import fs from 'node:fs';
import path from 'node:path';
import {
  transact, nextId, history, log, today, localStamp, resolvePath, relPath, readDraft, STATUS, ROOT, ACTIVE_DRAFT_STATUSES, backupNow,
} from '../../tools/lib/store.mjs';
import * as core from '../../tools/lib/review-core.mjs';
import { SUBMITTED_STATUSES } from './kanban.mjs';

export class ActionError extends Error { constructor(message, extra = {}, status = 409) { super(message); this.extra = extra; this.status = status; } }
const wrap = async (fn) => {
  try { return await transact(fn); }
  catch (e) { if (e instanceof core.Refusal) throw new ActionError(e.message, e.extra || {}); throw e; }
};
const PACKAGE_KINDS = ['cover-letter', 'application-email'];
const PACKAGE_FILES = ['cv-tailoring.md', 'submission.md', 'answers.md'];
const PLACEHOLDER = /\[(?:DA COMPLETARE|TO COMPLETE|TODO)[^\]]*\]/g;

// The package folder of an application (where its cover letter lives).
export function packageDir(db, appId) {
  const d = db.Outbox.filter(x => x.app_id === appId && PACKAGE_KINDS.includes(x.kind)).sort((a, b) => (a.draft_id < b.draft_id ? 1 : -1));
  const active = d.find(x => ACTIVE_DRAFT_STATUSES.includes(x.status)) || d[0];
  return active ? path.dirname(resolvePath(active.file)) : null;
}
// Placeholders anywhere in the package (letter, answers, ...): approval in JobPilot is refused while any is left,
// so missing facts are always completed by Mohamed and never invented.
export function packagePlaceholders(db, appId) {
  const out = [];
  for (const p of core.packageContents(db, appId).parts) {
    if (!/\.md$/.test(p.file)) continue;
    // the YAML front matter holds notes for the reviewer (never sent): only the content is checked
    const text = fs.readFileSync(resolvePath(p.file), 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
    const m = text.match(PLACEHOLDER) || [];
    for (const x of new Set(m)) out.push({ file: p.file, text: x });
  }
  return out;
}

const instr = (what, hash) => `Mohamed clicked "${what}" in JobPilot after reviewing the full package${hash ? ` (package ${hash})` : ''}`;

export async function approveApplication(appId, { expectedHash }) {
  return wrap((db) => {
    const a = core.find(db, 'Applications', appId); if (!a) throw new ActionError(`${appId} not found`, {}, 404);
    const cur = core.packageContents(db, appId);
    if (!expectedHash || expectedHash !== cur.hash) throw new ActionError('The package changed since you opened it. Review the current version and approve again.', { current_hash: cur.hash });
    const ph = packagePlaceholders(db, appId);
    if (ph.length) throw new ActionError(`Complete the missing information first: ${ph.map(p => `${p.text} (${p.file})`).join('; ')}`, { placeholders: ph });
    if (a.status === 'Approved') { const st = core.approvalStatus(db, appId); if (st.valid) return { ok: true, already: true, approval_id: a.approval_id, hash: st.hash }; a.status = 'Awaiting approval'; }
    const r = core.decide(db, { id: appId, decision: 'approved', instruction: instr('Approve', cur.hash), via: 'jobpilot' });
    return { ...r, hash: cur.hash };
  });
}

// Vacancy: "prepare an application" (approval of the vacancy only; nothing is sent or submitted).
export async function decideVacancy(vacId) {
  return wrap((db) => core.decide(db, { id: vacId, decision: 'approved', instruction: 'Mohamed clicked "Prepare application" in JobPilot', via: 'jobpilot' }));
}
export async function rejectItem(id, { reason }) {
  if (!reason || !String(reason).trim()) throw new ActionError('A rejection reason is required.', {}, 400);
  return wrap((db) => core.decide(db, { id, decision: 'rejected', instruction: `Mohamed clicked "Reject" in JobPilot`, reason: String(reason).slice(0, 500), via: 'jobpilot' }));
}

export async function approveEmail(draftId, { expectedHash }) {
  return wrap((db) => {
    const d = core.find(db, 'Outbox', draftId); if (!d) throw new ActionError(`${draftId} not found`, {}, 404);
    const h = readDraft(d.file).hash;
    if (!expectedHash || expectedHash !== h) throw new ActionError('The email changed since you opened it. Review it again.', { current_hash: h });
    const st = core.emailState(db, d);
    if (st.problems.length) throw new ActionError(`This e-mail is not ready for approval: ${st.problems.join('; ')}`, { problems: st.problems });
    if (d.status === 'Approved' && d.approved_hash === h) return { ok: true, already: true };
    return core.decide(db, { id: draftId, decision: 'approved', instruction: instr('Approve', h), via: 'jobpilot' });
  });
}

// Called only after the provider confirmed the action (evidence). Never on failure or uncertainty.
export async function recordSubmission(appId, { channel, evidence, manual = false, date = today() }) {
  return wrap((db) => {
    const r = core.markSubmitted(db, { id: appId, date, channel: manual ? core.manualChannel(channel) : `Automated - ${channel}`, via: 'jobpilot', instruction: manual ? 'Mohamed confirmed in JobPilot that he submitted the approved package himself' : 'Approve & Execute by Mohamed in JobPilot; submission confirmed by the portal' });
    history(db, { item_type: 'application', item_id: appId, action: 'execution-evidence', by: 'jobpilot', via: 'jobpilot', details: JSON.stringify(evidence || {}).slice(0, 1500) });
    return r;
  });
}
export async function recordSent(draftId, { evidence, date = today() }) {
  return wrap((db) => {
    const r = core.markSent(db, { id: draftId, date, via: 'jobpilot', instruction: 'Approve & Execute by Mohamed in JobPilot; sent through Outlook (Gmail), confirmed in the Sent folder' });
    history(db, { item_type: 'email', item_id: draftId, action: 'execution-evidence', by: 'jobpilot', via: 'jobpilot', details: JSON.stringify(evidence || {}).slice(0, 1500) });
    return r;
  });
}
// Mohamed, 2026-12-12: he pastes the recruiter's LinkedIn profile; the message is prepared at once (no agent).
export async function prepareLinkedIn(appId, { url, name, reason, style }) {
  return wrap((db) => core.prepareLinkedInMessage(db, { app_id: appId, url, name, reason, style, via: 'jobpilot' }));
}
// He sent the approved LinkedIn message himself: record it (the approved text must be unchanged).
// Mohamed, 2026-12-12: one click. "Mark as sent" approves this exact text (if not approved yet) and records it as sent.
export async function markLinkedInSent(draftId, { date = today(), expectedHash = '' }) {
  return wrap((db) => {
    const d = core.find(db, 'Outbox', draftId); if (!d) throw new ActionError(`${draftId} not found`, {}, 404);
    if (!core.isLinkedInDraft(d)) throw new ActionError('Only LinkedIn messages are marked as sent by hand; e-mails are sent by JobPilot.');
    const h = readDraft(d.file).hash;
    if (!(d.status === 'Approved' && d.approved_hash === h)) {
      if (!expectedHash || expectedHash !== h) throw new ActionError('The message changed since you opened it. Review it again.', { current_hash: h });
      core.decide(db, { id: draftId, decision: 'approved', instruction: `Mohamed clicked "Mark as sent" in JobPilot after sending this exact LinkedIn message himself (${h})`, via: 'jobpilot' });
    }
    return core.markSent(db, { id: draftId, date, via: 'jobpilot', instruction: 'Mohamed clicked "Mark as sent" in JobPilot (password confirmed) after sending the approved LinkedIn message himself' });
  });
}
// Mohamed submitted it HIMSELF on a manual-only portal (no package approval needed: nothing was sent by JobPilot).
export async function recordManualSubmission(id, { date, evidence = '' }) {
  return wrap((db) => core.recordManualSubmission(db, { id, date, via: 'jobpilot', evidence, instruction: 'Mohamed clicked "Mark as Submitted" in JobPilot (password confirmed) after submitting on the original website' }));
}
// A failed / blocked / uncertain execution is recorded honestly in the history; the status does NOT change.
// Mohamed removes an e-mail draft or a research record he finds pointless (kept as Discarded, with its history).
export async function discard(id, { reason = '' }) {
  return wrap((db) => core.discardItem(db, { id, reason: String(reason).slice(0, 500), via: 'jobpilot', instruction: 'Mohamed clicked "Delete" in JobPilot (password confirmed)' }));
}

export async function recordExecutionProblem(itemId, { result, error, evidence }) {
  return wrap((db) => {
    const type = itemId.startsWith('A-') ? 'application' : 'email';
    history(db, { item_type: type, item_id: itemId, action: `execution-${result}`, by: 'jobpilot', via: 'jobpilot', details: [error, evidence && JSON.stringify(evidence).slice(0, 800)].filter(Boolean).join(' | ') });
    log(db, { agent: 'jobpilot', action: `execution-${result}`, entity: type === 'application' ? 'Applications' : 'Outbox', entity_id: itemId, details: error || '' });
    return { ok: true };
  });
}

// Kanban moves (C7): only statuses after submission, and never Approved / submitted by dragging.
export const MOVABLE_TARGETS = ['Acknowledged', 'Screening', 'Assessment', 'Interview', 'Offer', 'Accepted', 'Rejected', 'Withdrawn', 'No response', 'Closed - project on hold'];
export async function changeStatus(appId, { status, reason = '' }) {
  if (!MOVABLE_TARGETS.includes(status)) throw new ActionError(`"${status}" cannot be set from the board. Approval and submission happen only through Approve & Execute.`, {}, 400);
  if (status === 'Rejected' && !String(reason).trim()) throw new ActionError('Record the rejection reason.', {}, 400);
  return wrap((db) => {
    const a = core.find(db, 'Applications', appId); if (!a) throw new ActionError(`${appId} not found`, {}, 404);
    if (!SUBMITTED_STATUSES.includes(a.status)) throw new ActionError(`${appId} is ${a.status}: only submitted applications can be moved on the board.`);
    if (a.status === status) return { ok: true, unchanged: true };
    backupNow(`before-status-${appId}`);
    const old = a.status;
    Object.assign(a, { status, status_date: today() });
    if (reason) a.notes = [a.notes, `[${today()} Mohamed via JobPilot] ${status}: ${reason}`].filter(Boolean).join(' || ');
    history(db, { item_type: 'application', item_id: appId, action: 'status-changed', by: 'Mohamed', via: 'jobpilot', details: `${old} → ${status}${reason ? ` | reason: ${reason}` : ''}` });
    log(db, { agent: 'jobpilot', action: 'status-change', entity: 'Applications', entity_id: appId, details: `${old} → ${status}` });
    return { ok: true, from: old, to: status };
  });
}

// Edit a document of the package. Letters/emails become a new draft version (reviseDraft); the other package
// files are versioned in outbox/.versions. Any change invalidates the approval (C2), and the application returns to
// "Awaiting approval" so it is visibly waiting for a new approval.
export async function saveDocument(appOrDraftId, { file, content, reason }) {
  if (typeof content !== 'string' || content.length > 200000) throw new ActionError('Invalid content', {}, 400);
  return wrap((db) => {
    let appId = appOrDraftId; let draft = null;
    if (appOrDraftId.startsWith('D-')) { draft = core.find(db, 'Outbox', appOrDraftId); if (!draft) throw new ActionError('not found', {}, 404); appId = String(draft.app_id || '').split(',')[0].trim(); }
    const abs = resolvePath(file);
    const allowed = new Set();
    if (draft) allowed.add(resolvePath(draft.file));
    if (appId && appId.startsWith('A-')) {
      const dir = packageDir(db, appId);
      for (const d of db.Outbox.filter(x => x.app_id === appId && [...ACTIVE_DRAFT_STATUSES, 'Research required'].includes(x.status))) allowed.add(resolvePath(d.file));
      if (dir) for (const n of PACKAGE_FILES) allowed.add(path.join(dir, n));
    }
    if (![...allowed].some(f => path.resolve(f) === path.resolve(abs))) throw new ActionError('This file is not part of the package and cannot be edited here.', {}, 403);
    const before = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
    if (before.replace(/\r\n/g, '\n') === content.replace(/\r\n/g, '\n')) return { ok: true, unchanged: true };
    const d = db.Outbox.find(x => path.resolve(resolvePath(x.file)) === path.resolve(abs) && [...ACTIVE_DRAFT_STATUSES, 'Research required'].includes(x.status));
    if (!d) {
      const vdir = process.env.JOBSEARCH_VERSIONS_DIR || path.join(ROOT, 'outbox', '.versions');
      fs.mkdirSync(vdir, { recursive: true });
      const base = `${appId}.${path.basename(abs, '.md')}`;
      const n = fs.readdirSync(vdir).filter(f => f.startsWith(base + '.v')).length + 1;
      if (before) fs.copyFileSync(abs, path.join(vdir, `${base}.v${n}.md`));
      backupNow(`before-edit-${appId}`);
    }
    fs.writeFileSync(abs, content);
    let r = { ok: true };
    if (d) r = core.reviseDraft(db, { id: d.draft_id, reason: reason || 'edited in JobPilot', by: 'Mohamed', via: 'jobpilot', requested_by: 'Mohamed' });
    else history(db, { item_type: 'application', item_id: appId, action: 'edited', by: 'Mohamed', via: 'jobpilot', details: `${relPath(abs)}: ${reason || 'edited in JobPilot'}` });
    const a = appId && core.find(db, 'Applications', appId);
    if (a && a.status === 'Approved') { a.status = 'Awaiting approval'; a.status_date = today(); history(db, { item_type: 'application', item_id: appId, action: 'approval-invalidated', by: 'jobpilot', via: 'jobpilot', details: `${relPath(abs)} changed after approval: needs a new approval` }); }
    return { ...r, file: relPath(abs) };
  });
}

// Use a tailored CV (registered in Documents) for an application: the package changes, so approval is needed again.
export async function useCv(appId, { cvVersion, docRecord }) {
  return wrap((db) => {
    const a = core.find(db, 'Applications', appId); if (!a) throw new ActionError(`${appId} not found`, {}, 404);
    if (['Applied', ...SUBMITTED_STATUSES].includes(a.status)) throw new ActionError(`${appId} was already submitted; its CV cannot change.`);
    backupNow(`before-cv-${appId}`);
    if (docRecord) {
      const ex = db.Documents.find(x => x.version === docRecord.version);
      if (ex) Object.assign(ex, docRecord, { doc_id: ex.doc_id });
      else db.Documents.push({ doc_id: nextId(db, 'Documents'), ...docRecord });
    }
    const old = a.cv_version;
    a.cv_version = cvVersion;
    if (a.status === 'Approved') a.status = 'Awaiting approval';
    a.status_date = today();
    history(db, { item_type: 'application', item_id: appId, action: 'cv-changed', by: 'Mohamed', via: 'jobpilot', details: `${old || '-'} → ${cvVersion} (approval needed again)` });
    return { ok: true, from: old, to: cvVersion };
  });
}

// Lead from an employer/confirmation e-mail for the company's contact research (not a verified contact).
export async function addResearchLead(rec) { return wrap((db) => core.addResearchLead(db, rec)); }

export async function logInteraction(rec) {
  return wrap((db) => {
    const i = { interaction_id: nextId(db, 'Interactions'), date: rec.date || today(), app_id: rec.app_id || '', contact_id: rec.contact_id || '', type: rec.type, direction: rec.direction, summary: String(rec.summary || '').slice(0, 500), outcome: rec.outcome || '', created_by: 'jobpilot', origin: rec.origin || 'jobpilot' };
    db.Interactions.push(i);
    return { ok: true, interaction_id: i.interaction_id };
  });
}

export async function historyNote({ item, action, details, type = 'document' }) {
  return wrap((db) => { history(db, { item_type: type, item_id: item, action, by: 'Mohamed', via: 'jobpilot', details }); return { ok: true }; });
}
export { STATUS, localStamp };
