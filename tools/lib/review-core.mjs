// Review workflow core: decisions (approve/reject), edits (versioned), sends/submissions,
// review cards, review queue, daily dashboard, task board. Shared by tools/tracker.mjs and tools/review.mjs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  ROOT, SHEETS, CLOSED_APP_STATUSES, ACTIVE_DRAFT_STATUSES, DRAFT_KINDS, nextId, log, history, readDraft, snapshot,
  relPath, resolvePath, duplicateCheck, computeNextAction, today, daysBetween, localStamp, backupNow, STATUS, companyKey, writeDraft,
} from './store.mjs';

export class Refusal extends Error { constructor(msg, extra) { super(msg); this.extra = extra; } }
const fail = (msg, extra = {}) => { throw new Refusal(msg, extra); };
export const sheetOf = (id) => ({ V: 'Vacancies', A: 'Applications', C: 'Contacts', I: 'Interactions', P: 'Approvals', D: 'Outbox', F: 'Documents', T: 'Tasks', H: 'Review_History', R: 'Contact_Research' })[String(id).split('-')[0]];
export const find = (db, sheet, id) => db[sheet].find(r => r[SHEETS[sheet].id] === id);
const PACKAGE_KINDS = ['cover-letter', 'application-email'];
const unattended = () => process.env.JOBSEARCH_UNATTENDED === '1';
const fileHash = (file) => readDraft(file).hash;
const PLACEHOLDER = /\[(?:DA COMPLETARE|TO COMPLETE|TODO)[^\]]*\]/g;
const placeholdersIn = (file) => readDraft(file).body.match(PLACEHOLDER) || [];
// Backup before every important change (C3): decisions, edits, sends, submissions. If it fails, nothing changes.
const preChange = (reason) => { try { backupNow(reason); } catch (e) { fail(`Backup before change failed (${e.message}); nothing was changed.`); } };

// ------------------------------------------------------------------ application package hash (C2, approved by Mohamed 2026-12-05)
// An application approval covers the EXACT: cover letter / application email (incl. recipient, subject, body),
// CV file (bytes), CV tailoring notes, application answers / submission instructions (submission.md),
// target URL and CV version name. Any change to any of them invalidates the approval.
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
export function packageContents(db, appId) {
  const a = find(db, 'Applications', appId); if (!a) fail(`${appId} not found`);
  const drafts = db.Outbox.filter(x => x.app_id === appId && PACKAGE_KINDS.includes(x.kind) && ACTIVE_DRAFT_STATUSES.includes(x.status)).sort((x, y) => (x.draft_id < y.draft_id ? -1 : 1));
  const parts = [];
  const missing = [];
  for (const d of drafts) parts.push({ role: `${d.kind} ${d.draft_id}`, file: relPath(d.file), hash: sha(fs.readFileSync(resolvePath(d.file))) });
  const cv = cvFile(db, a.cv_version);
  if (cv) parts.push({ role: `cv ${a.cv_version}`, file: relPath(cv), hash: sha(fs.readFileSync(cv)) });
  else missing.push(`CV file for cv_version "${a.cv_version || '(not set)'}"`);
  const dir = drafts[0] ? path.dirname(resolvePath(drafts[0].file)) : '';
  for (const n of ['cv-tailoring.md', 'submission.md', 'answers.md']) {
    const f = dir && path.join(dir, n);
    if (f && fs.existsSync(f)) parts.push({ role: n.replace('.md', ''), file: relPath(f), hash: sha(fs.readFileSync(f)) });
  }
  const target = `url=${a.url || ''}|cv_version=${a.cv_version || ''}`;
  const hash = sha(parts.map(p => `${p.role}|${p.file}|${p.hash}`).join('\n') + '\n' + target).slice(0, 24);
  return { hash, parts, target, missing };
}
// Is the stored approval of an application still valid for the files as they are now?
export function approvalStatus(db, appId) {
  const a = find(db, 'Applications', appId); if (!a) fail(`${appId} not found`);
  const p = a.approval_id && find(db, 'Approvals', a.approval_id);
  if (a.status !== 'Approved' || !p || p.decision !== 'approved') return { approved: false, valid: false, reason: `${appId} is ${a.status}` };
  if (!p.content_hash) return { approved: true, valid: false, reason: 'approval was recorded before package hashing (C2); approve the current package again' };
  const now = packageContents(db, appId);
  return now.hash === p.content_hash ? { approved: true, valid: true, hash: now.hash } : { approved: true, valid: false, reason: 'the package (CV, letter, answers, recipient or URL) changed after approval; review and approve it again', approved_hash: p.content_hash, current_hash: now.hash };
}

// ------------------------------------------------------------------ drafts
export function addDraft(db, d, { agent, task } = {}) {
  if (!d.file || !fs.existsSync(resolvePath(d.file))) fail('draft file must exist (write it under outbox/ first)');
  let { meta, hash } = readDraft(d.file);
  const kind = d.kind || meta.kind;
  if (!DRAFT_KINDS.includes(kind)) fail(`kind is required, one of: ${DRAFT_KINDS.join(', ')}`);
  const appId = d.app_id || meta.app_id || '';
  if (!PACKAGE_KINDS.includes(kind)) {
    for (const k of ['to', 'channel', 'subject']) if (!(d[k] || meta[k])) fail(`Message drafts need "${k}" in the file header (or the JSON).`);
    // No e-mail draft without a verified recruitment recipient: record the employer research instead (research-open / research-update).
    if (/e-?mail/i.test(meta.channel || d.channel || '')) {
      const apps = String(appId).split(',').map(x => x.trim()).filter(Boolean).map(x => find(db, 'Applications', x)).filter(Boolean);
      const rcpt = verifiedRecipient(db, meta.to || d.to, apps.map(a => a.company_key).filter(Boolean));
      if (!rcpt.ok) fail(`No e-mail draft without a verified recruitment recipient: ${rcpt.problem}. Record the employer research instead (research-open / research-update); draft the e-mail once a verified contact exists.`);
      if (attachDefaultCv(d.file)) ({ meta, hash } = readDraft(d.file));   // the approved CV is attached to every e-mail by default
    }
  }
  const dup = db.Outbox.find(x => appId && x.app_id === appId && x.kind === kind && (kind !== 'referral' || x.contact_id === d.contact_id) && ACTIVE_DRAFT_STATUSES.includes(x.status));
  if (dup) return { ok: true, existing: dup.draft_id, note: `An active ${kind} draft already exists for ${appId}; revise it instead of creating a new one.` };
  const rec = {};
  for (const k of SHEETS.Outbox.cols) rec[k] = d[k] ?? meta[k] ?? '';
  Object.assign(rec, { draft_id: nextId(db, 'Outbox'), created: today(), app_id: appId, kind, file: relPath(d.file), status: 'Awaiting approval', version: '1', body_hash: hash, approved_hash: '', created_by: agent || 'agent' });
  const snap = snapshot(rec.draft_id, 1, rec.file);
  db.Outbox.push(rec);
  history(db, { item_type: 'email', item_id: rec.draft_id, action: 'drafted', by: agent || 'agent', via: 'tracker', version: 1, details: `${kind} for ${appId || '-'}: ${rec.subject || ''}`, snapshot: snap });
  log(db, { agent, task_id: task, action: 'add-draft', entity: 'Outbox', entity_id: rec.draft_id, details: rec.subject });
  return { ok: true, draft_id: rec.draft_id };
}

// Record a new version of a draft after its file was edited (by Mohamed in an editor, or by an agent on his instruction).
export function reviseDraft(db, { id, reason = '', by = 'agent', via = 'tracker', requested_by = '' }) {
  const d = find(db, 'Outbox', id); if (!d) fail(`${id} not found`);
  if (![...ACTIVE_DRAFT_STATUSES, 'Research required'].includes(d.status)) fail(`${id} is ${d.status}; only active drafts can be revised`);
  let { meta, hash } = readDraft(d.file);
  if (isMessageDraft(d) && attachDefaultCv(d.file)) ({ meta, hash } = readDraft(d.file));
  if (hash === d.body_hash) return { ok: true, unchanged: true, note: 'File content is identical to the recorded version' };
  const wasApproved = d.status === 'Approved';
  preChange(`before-edit-${id}`);
  const version = Number(d.version || 1) + 1;
  const snap = snapshot(id, version, d.file);
  Object.assign(d, { version: String(version), body_hash: hash, status: 'Awaiting approval', approved_hash: '' });
  for (const k of ['to', 'channel', 'subject']) if (meta[k]) d[k] = meta[k];
  // A message without a verified recipient stays parked (it is not "awaiting approval").
  if (isMessageDraft(d) && !isLinkedInDraft({ ...d, channel: meta.channel || d.channel }) && !verifiedRecipient(db, meta.to || d.to, appIdsOf(d).map(x => find(db, 'Applications', x)?.company_key).filter(Boolean)).ok) d.status = 'Research required';
  history(db, { item_type: d.kind && PACKAGE_KINDS.includes(d.kind) ? 'application' : 'email', item_id: id, action: 'edited', by, via, version, details: [reason, requested_by && `requested by ${requested_by}`, wasApproved && 'previous approval invalidated: needs re-approval'].filter(Boolean).join(' | '), snapshot: snap });
  return { ok: true, id, version, status: d.status, reapproval_needed: true, was_approved: wasApproved };
}

// ------------------------------------------------------------------ decisions
export function decide(db, { id, decision, instruction, via = 'orchestrator', reason = '' }) {
  if (unattended()) fail('Decisions are disabled in unattended (scheduled) runs');
  if (!['approved', 'rejected'].includes(decision)) fail('decision must be approved|rejected');
  if (!instruction) fail("instruction must quote Mohamed's explicit decision");
  const sheet = sheetOf(id); const rec = sheet && find(db, sheet, id); if (!rec) fail(`${id} not found`);
  const approval = { approval_id: nextId(db, 'Approvals'), timestamp: localStamp(), subject_type: sheet, subject_id: id, decision, decided_by: 'Mohamed', instruction, notes: [reason, `via ${via}`].filter(Boolean).join(' | '), content_hash: '' };
  preChange(`before-${decision === 'approved' ? 'approve' : 'reject'}-${id}`);
  const touched = [];
  if (sheet === 'Vacancies') {
    rec.user_decision = decision + (reason ? `: ${reason}` : ''); rec.status = decision === 'approved' ? 'Approved' : 'Dismissed';
    const s = db.Shortlist.filter(x => x.vacancy_id === id); s.forEach(x => (x.user_decision = rec.user_decision));
  } else if (sheet === 'Applications') {
    if (!['Draft', 'Awaiting approval', 'Approved'].includes(rec.status)) fail(`${id} is ${rec.status}; nothing to decide`);
    const pkg = db.Outbox.filter(x => x.app_id === id && PACKAGE_KINDS.includes(x.kind) && ACTIVE_DRAFT_STATUSES.includes(x.status));
    if (decision === 'approved') {
      const chk = duplicateCheck(db, { company: rec.company, title: rec.title, url: rec.url }, rec.app_id);
      if (chk.verdict === 'BLOCK') fail('Cannot approve: duplicate of an existing application', chk);
      const v = find(db, 'Vacancies', rec.vacancy_id);
      if (v && v.verified_date && daysBetween(v.verified_date, today()) > 3) fail(`Vacancy last verified ${v.verified_date}; ask job-researcher to re-verify it is still open, then approve.`);
      if (!pkg.length) fail(`${id} has no cover letter / application draft registered; application-manager must prepare the package first.`);
      for (const p of pkg) { const ph = placeholdersIn(p.file); if (ph.length) fail(`${p.draft_id} still has ${ph.length} placeholder(s) to complete: ${[...new Set(ph)].join(' ')}. Edit it first.`); }
      const contents = packageContents(db, id);
      if (contents.missing.length) fail(`Cannot approve ${id}: missing ${contents.missing.join(', ')}. The approval must cover the exact CV file.`);
      approval.content_hash = contents.hash;
      approval.notes = [approval.notes, `package: ${contents.parts.map(p => p.role).join(', ')}`].join(' | ');
      for (const p of pkg) { Object.assign(p, { status: 'Approved', approved_hash: fileHash(p.file), body_hash: fileHash(p.file), approval_id: approval.approval_id }); touched.push(p.draft_id); }
      rec.status = 'Approved'; if (v) v.status = 'Approved';
    } else {
      rec.status = 'Declined by Mohamed';
      const v = find(db, 'Vacancies', rec.vacancy_id); if (v) { v.status = 'Dismissed'; v.user_decision = `rejected: ${reason}`; }
      for (const p of pkg) { p.status = 'Rejected by Mohamed'; touched.push(p.draft_id); }
    }
    rec.status_date = today(); rec.approval_id = approval.approval_id; Object.assign(rec, computeNextAction(rec));
  } else if (sheet === 'Outbox') {
    if (![...ACTIVE_DRAFT_STATUSES, ...(decision === 'rejected' ? ['Research required'] : [])].includes(rec.status)) fail(`${id} is ${rec.status}; nothing to decide`);
    if (PACKAGE_KINDS.includes(rec.kind) && decision === 'approved') fail(`${id} is part of application ${rec.app_id}; approve the application instead.`);
    if (decision === 'approved') { const ph = placeholdersIn(rec.file); if (ph.length) fail(`${id} still has placeholder(s): ${[...new Set(ph)].join(' ')}. Edit it first.`); }
    if (decision === 'approved') draftAttachments(readDraft(rec.file).meta);  // refuses missing / changed / disallowed attachments
    if (decision === 'approved') { const st = emailState(db, rec); if (st.problems.length) fail(`${id} is not ready for approval: ${st.problems.join('; ')}`, { problems: st.problems }); }
    if (decision === 'approved') { const h = fileHash(rec.file); Object.assign(rec, { status: 'Approved', approved_hash: h, body_hash: h }); approval.content_hash = h; }
    else rec.status = 'Rejected by Mohamed';
    rec.approval_id = approval.approval_id;
  } else fail(`Cannot decide on ${sheet}`);
  db.Approvals.push(approval);
  const type = { Vacancies: 'vacancy', Applications: 'application', Outbox: 'email' }[sheet];
  history(db, { item_type: type, item_id: id, action: decision, by: 'Mohamed', via, version: rec.version || '', details: [instruction, reason && `reason: ${reason}`, touched.length && `also: ${touched.join(',')}`].filter(Boolean).join(' | ') });
  log(db, { agent: via, action: 'decision', entity: sheet, entity_id: id, details: `${decision}: ${instruction}` });
  return { ok: true, id, decision, approval_id: approval.approval_id, status: rec.status, also: touched };
}

// Mohamed confirms he sent an approved message himself.
export function markSent(db, { id, date = today(), via = 'orchestrator', instruction = '' }) {
  if (unattended()) fail('Recording a send is disabled in unattended runs');
  const d = find(db, 'Outbox', id); if (!d) fail(`${id} not found`);
  if (d.status !== 'Approved') fail(`${id} is ${d.status}. Only approved drafts can be marked as sent.`);
  if (fileHash(d.file) !== d.approved_hash) fail(`${id} was changed after approval. Review and approve the new version first.`);
  preChange(`before-sent-${id}`);
  Object.assign(d, { status: 'Sent by user', sent_date: date });
  const apps = String(d.app_id || '').split(',').map(x => x.trim()).filter(Boolean).map(x => find(db, 'Applications', x)).filter(Boolean);
  for (const a of apps) {
    if (['followup1', 'followup2'].includes(d.kind)) a.followups_sent = Number(a.followups_sent || 0) + 1;
    a.last_contact_date = date; Object.assign(a, computeNextAction(a));
  }
  const a = apps[0];
  const c = d.contact_id && find(db, 'Contacts', d.contact_id); if (c) { c.outreach_status = 'sent'; c.outreach_date = date; }
  db.Interactions.push({ interaction_id: nextId(db, 'Interactions'), date, app_id: d.app_id, contact_id: d.contact_id, type: d.kind, direction: 'out', summary: `Sent by Mohamed via ${d.channel}: ${d.subject}`, outcome: '', created_by: via, origin: 'review' });
  history(db, { item_type: 'email', item_id: id, action: 'sent', by: 'Mohamed', via, version: d.version, details: [instruction, `channel ${d.channel}`, `to ${d.to}`].filter(Boolean).join(' | ') });
  return { ok: true, id, status: d.status, apps: apps.map(x => ({ app_id: x.app_id, followups_sent: x.followups_sent, next_action: x.next_action, next_action_date: x.next_action_date })) };
}

// Mohamed confirms he submitted an approved application himself.
export function markSubmitted(db, { id, date = today(), channel = '', via = 'orchestrator', instruction = '' }) {
  if (unattended()) fail('Recording a submission is disabled in unattended runs');
  const a = find(db, 'Applications', id); if (!a) fail(`${id} not found`);
  if (a.status !== 'Approved') fail(`APPROVAL GATE: ${id} is ${a.status}. It must be approved before it can be marked as submitted.`);
  const pkg = db.Outbox.filter(x => x.app_id === id && PACKAGE_KINDS.includes(x.kind) && x.status === 'Approved');
  for (const p of pkg) if (fileHash(p.file) !== p.approved_hash) fail(`${p.draft_id} (${p.kind}) changed after approval; re-approve ${id} first.`);
  const st = approvalStatus(db, id);
  if (!st.valid) fail(`APPROVAL GATE: ${id}: ${st.reason}.`, st);
  preChange(`before-submitted-${id}`);
  Object.assign(a, { status: 'Applied', applied_date: date, date_confidence: 'exact', status_date: today(), followups_sent: a.followups_sent || 0 });
  if (channel) a.channel = channel;
  Object.assign(a, computeNextAction(a));
  for (const p of pkg) Object.assign(p, { status: 'Sent by user', sent_date: date });
  const v = find(db, 'Vacancies', a.vacancy_id); if (v) v.status = 'Applied';
  openResearch(db, { app_ids: [id], by: via });   // employer contact research starts at submission
  db.Interactions.push({ interaction_id: nextId(db, 'Interactions'), date, app_id: id, type: 'application', direction: 'out', summary: `Submitted by Mohamed via ${a.channel || a.source}`, outcome: '', created_by: via, origin: 'review' });
  history(db, { item_type: 'application', item_id: id, action: 'submitted', by: 'Mohamed', via, details: [instruction, `channel ${a.channel || a.source}`, `cv ${a.cv_version}`].filter(Boolean).join(' | ') });
  return { ok: true, app: { app_id: id, status: a.status, applied_date: date, next_action: a.next_action, next_action_date: a.next_action_date } };
}

// ------------------------------------------------------------------ e-mail attachments
// A draft names its attachments in the header: "attachments: profile/cv/approved/X.pdf#<sha16>, ...". The header is
// part of the draft hash, so an approval covers the exact files (bytes, via the fingerprint). Only approved CVs and
// files of the outbox can be attached: never personal documents.
export function draftAttachments(meta) {
  const raw = String(meta?.attachments || '').trim(); if (!raw) return [];
  return raw.split(',').map(x => x.trim()).filter(Boolean).map(x => {
    const [file, want] = x.split('#').map(y => y.trim());
    const abs = resolvePath(file); const rel = relPath(abs).replace(/\\/g, '/');
    if (!/^(profile\/cv\/approved|outbox)\//.test(rel) || rel.includes('..') || path.isAbsolute(rel)) fail(`Attachment not allowed: ${file} (only approved CVs in profile/cv/approved or files in outbox)`);
    if (!fs.existsSync(abs)) fail(`Attachment not found: ${file}`);
    const full = sha(fs.readFileSync(abs)); const got = full.slice(0, 16);
    if (want !== got) fail(`Attachment ${rel} does not match the fingerprint in the draft (${want || 'none'}, file is ${got}). The draft must name the exact file version.`);
    // A CV attachment must be byte-identical to an approved CV (also the renamed copies in profile/cv/approved/send/).
    if (rel.startsWith('profile/cv/approved/') && /\.pdf$/i.test(rel) && !approvedCvHashes().has(full)) fail(`Attachment ${rel} is not an approved CV version (its bytes match no approved CV).`);
    return { file: rel, abs, sha: got, size: fs.statSync(abs).size, name: path.basename(rel), cv: rel.startsWith('profile/cv/approved/') };
  });
}
export const attachmentRef = (file) => { const abs = resolvePath(file); return `${relPath(abs).replace(/\\/g, '/')}#${sha(fs.readFileSync(abs)).slice(0, 16)}`; };
// The approved CVs are the PDFs directly in profile/cv/approved/ (approved by Mohamed; any content change = new approval).
function approvedCvHashes() {
  const dir = path.join(ROOT, 'profile', 'cv', 'approved');
  return new Set(fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => /\.pdf$/i.test(f)).map(f => sha(fs.readFileSync(path.join(dir, f)))) : []);
}
// Default CV for e-mails (Mohamed, 2026-12-06: "attach it to all emails"): the renamed copy of the approved CV in
// profile/cv/approved/send/<lang>/ (one PDF per language, byte-identical to the approved CV).
export function defaultCv(lang = 'it') {
  const dir = path.join(ROOT, 'profile', 'cv', 'approved', 'send', lang === 'en' ? 'en' : 'it');
  const f = fs.existsSync(dir) && fs.readdirSync(dir).find(x => /\.pdf$/i.test(x));
  return f ? relPath(path.join(dir, f)) : null;
}
export const draftLang = (meta, body) => String(meta?.lang || meta?.language || (/\b(gentile|buongiorno|buonasera|cordiali saluti|candidatura|distinti saluti)\b/i.test(body || '') ? 'it' : 'en')).slice(0, 2).toLowerCase();
// Adds "attachments: <default CV>#<sha16>" to an e-mail draft that names no attachment. Returns the ref, or null.
export function attachDefaultCv(file) {
  const { meta, body } = readDraft(file);
  if (String(meta.attachments || '').trim() || !/e-?mail/i.test(meta.channel || '')) return null;
  const cv = defaultCv(draftLang(meta, body)); if (!cv) return null;
  const ref = attachmentRef(cv);
  writeDraft(file, { ...meta, attachments: ref }, body);
  return ref;
}

// ------------------------------------------------------------------ e-mail readiness + employer contact research
// Mohamed, 2026-12-06: an e-mail is "Ready for Approval" only with a verified recruitment recipient (researched, with a
// source), a subject, a complete message, the correct application and the approved CV attached. Without a recipient
// there is no e-mail draft: there is a Contact_Research record (Research required / in progress / Blocked / Contact found).
export const CONTACT_PURPOSES = ['recruitment', 'hr-person', 'generic', 'privacy', 'pec', 'other'];
export const RECRUITMENT_PURPOSES = ['recruitment', 'hr-person'];
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
export const addressOf = (to) => ((String(to || '').match(EMAIL_RE) || [])[0] || '').toLowerCase();
export const appIdsOf = (d) => String(d?.app_id || '').split(',').map(s => s.trim()).filter(Boolean);
export const isMessageDraft = (d) => !PACKAGE_KINDS.includes(d.kind);
// Mohamed, 2026-12-11: an application sent BY E-MAIL is shown in E-mails too (approved/sent through its application).
export const isListedEmail = (d) => isMessageDraft(d) || d.kind === 'application-email';
// Mohamed, 2026-12-12: LinkedIn messages to the recruiter he found on the posting are listed and approved like
// e-mails; JobPilot never sends them (no LinkedIn automation): he copies the approved text, sends it himself, and
// clicks "Mark as sent".
export const LINKEDIN_CHANNEL = 'LinkedIn message';
export const isLinkedInDraft = (d) => String(d?.channel || '').trim() === LINKEDIN_CHANNEL;
export function linkedinUrl(u) {
  const m = String(u || '').trim().match(/^https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/in\/([^/?#\s]+)\/?(?:[?#].*)?$/i);
  return m ? `https://www.linkedin.com/in/${decodeURIComponent(m[1]).toLowerCase()}/` : '';
}
function linkedinState(db, d, meta, body, problems, apps) {
  const url = linkedinUrl(meta.linkedin);
  const c = url && db.Contacts.find(x => linkedinUrl(x.linkedin_url) === url);
  if (!url) problems.push('no LinkedIn profile URL of the recipient');
  else if (!c) problems.push(`${url} is not a recorded contact`);
  else if (!String(c.info_source || '').trim()) problems.push(`${c.contact_id} has no recorded source`);
  else { const keys = apps.filter(Boolean).map(a => a.company_key).filter(Boolean); if (keys.length && c.company_key && !keys.includes(c.company_key)) problems.push(`${c.contact_id} belongs to ${c.company}, not to this application's company`); }
  if (body.replace(/\s+/g, ' ').trim().length < 80) problems.push('message is empty or incomplete');
  const ph = (body + ' ' + (meta.connect_note || '')).match(PLACEHOLDER) || []; if (ph.length) problems.push(`placeholders to complete: ${[...new Set(ph)].join(' ')}`);
  if (meta.connect_note && String(meta.connect_note).length > 200) problems.push(`connection note is ${String(meta.connect_note).length} characters (LinkedIn allows 200 on free accounts)`);
  let state = STATE_OF_STATUS[d.status] || (problems.length ? 'incomplete' : 'ready');
  return { state, ready: state === 'ready', problems, channel: 'linkedin', recipient: c && !problems.length ? { linkedin: url, contact_id: c.contact_id, name: c.name, source: c.info_source, purpose: c.contact_purpose } : null, recipient_problem: problems[0] || null, research_id: researchFor(db, d)?.research_id || null, research_status: researchFor(db, d)?.status || null, attachments: [], linkedin: url, connect_note: meta.connect_note || '' };
}

// company keys are already normalized (legal forms, Gruppo/Group, punctuation removed): compare exactly, never by substring
const sameCompany = (a, b) => !!a && !!b && a === b;
export function verifiedRecipient(db, to, companyKeys = []) {
  const addr = addressOf(to);
  if (!addr) return { ok: false, addr: '', problem: 'No e-mail recipient: research the employer contact first' };
  const c = db.Contacts.find(x => String(x.email || '').toLowerCase().split(/[\s,;]+/).includes(addr));
  if (!c) return { ok: false, addr, problem: `${addr} is not a researched contact (record it with its source first; never guess an address)` };
  const base = { addr, contact: c };
  if (c.email_verification !== 'verified') return { ...base, ok: false, problem: `${addr} (${c.contact_id}) is not verified` };
  if (!RECRUITMENT_PURPOSES.includes(c.contact_purpose)) return { ...base, ok: false, problem: `${addr} (${c.contact_id}) is not a recruitment contact (purpose: ${c.contact_purpose || 'not recorded'})` };
  if (!String(c.info_source || '').trim()) return { ...base, ok: false, problem: `${addr} (${c.contact_id}) has no recorded source` };
  if (companyKeys.length && c.company_key && !companyKeys.some(k => sameCompany(k, c.company_key))) return { ...base, ok: false, problem: `${addr} belongs to ${c.company}, not to this application's company` };
  return { ...base, ok: true };
}
export function researchFor(db, d) {
  const ids = appIdsOf(d);
  const open = db.Contact_Research.filter(r => r.status !== 'Discarded');
  return open.find(r => String(r.draft_ids || '').split(',').map(s => s.trim()).includes(d.draft_id))
    || open.find(r => ids.some(id => String(r.app_ids || '').split(',').map(s => s.trim()).includes(id))) || null;
}
const STATE_OF_STATUS = { 'Sent by user': 'sent', Approved: 'approved', Discarded: 'discarded', Superseded: 'superseded', 'Rejected by Mohamed': 'rejected' };
// One e-mail draft: its workflow state and every reason it is not ready.
export function emailState(db, d) {
  if (!isListedEmail(d)) return { state: 'package', ready: false, problems: [] };
  const problems = []; let meta = {}, body = '';
  try { ({ meta, body } = readDraft(d.file)); } catch { problems.push('draft file not found'); }
  const ids = appIdsOf(d); const apps = ids.map(id => find(db, 'Applications', id));
  if (apps.some(a => !a)) problems.push(`linked application not found (${ids.join(', ')})`);
  if (!ids.length && d.kind !== 'outreach') problems.push('no associated application');
  if (isLinkedInDraft({ channel: meta.channel || d.channel })) return linkedinState(db, d, meta, body, problems, apps);
  if (!/e-?mail/i.test(meta.channel || d.channel || '')) problems.push(`channel "${meta.channel || d.channel || '-'}" is not e-mail (JobPilot sends e-mails only)`);
  const keys = apps.filter(Boolean).map(a => a.company_key).filter(Boolean);
  const rcpt = verifiedRecipient(db, meta.to || d.to, keys);
  if (!rcpt.ok) problems.push(rcpt.problem);
  if (!String(meta.subject || d.subject || '').trim()) problems.push('no subject');
  if (body.replace(/\s+/g, ' ').trim().length < 80) problems.push('message is empty or incomplete');
  const ph = body.match(PLACEHOLDER) || []; if (ph.length) problems.push(`placeholders to complete: ${[...new Set(ph)].join(' ')}`);
  let attachments = [];
  try { attachments = draftAttachments(meta); } catch (e) { problems.push(e.message); }
  if (!attachments.some(a => a.cv)) problems.push('approved CV not attached');
  const research = researchFor(db, d);
  let state = STATE_OF_STATUS[d.status];
  if (!state) {
    if (!problems.length) state = 'ready';
    else if (!rcpt.ok) state = research?.status === 'Blocked' ? 'blocked' : research?.status === 'Research in progress' ? 'research_in_progress' : research ? 'research_required' : 'missing_recipient';
    else state = 'incomplete';
  }
  return { state, ready: state === 'ready', problems, recipient: rcpt.ok ? { email: rcpt.addr, contact_id: rcpt.contact.contact_id, name: rcpt.contact.name, source: rcpt.contact.info_source, verification: rcpt.contact.email_verification, purpose: rcpt.contact.contact_purpose } : null, recipient_problem: rcpt.ok ? null : rcpt.problem, research_id: research?.research_id || null, research_status: research?.status || null, attachments: attachments.map(({ file, sha: s, size, name, cv }) => ({ file, sha: s, size, name, cv })) };
}
export const readyForApproval = (db, d) => d.status === 'Awaiting approval' && emailState(db, d).ready;

const splitIds = (s) => String(s || '').split(',').map(x => x.trim()).filter(Boolean);
const joinIds = (...lists) => [...new Set(lists.flat().filter(Boolean))].join(',');
// Open (or reuse) the company's research record: one per company, never duplicated.
export function openResearch(db, { app_ids = [], company = '', by = 'system', notes = '' }) {
  const apps = app_ids.map(id => find(db, 'Applications', id)).filter(Boolean);
  const name = company || apps[0]?.company; if (!name) fail('company or app_ids is required');
  const key = companyKey(name);
  const existing = db.Contact_Research.find(r => r.status !== 'Discarded' && sameCompany(r.company_key, key));
  if (existing) {
    const merged = joinIds(splitIds(existing.app_ids), apps.map(a => a.app_id));
    if (merged !== existing.app_ids) {
      const added = apps.map(a => a.app_id).filter(id => !splitIds(existing.app_ids).includes(id));
      existing.app_ids = merged; existing.updated = today();
      if (existing.status === 'Contact found' || existing.status === 'Blocked') existing.notes = [existing.notes, `[${today()}] new application(s) linked: ${added.join(',')}`].filter(Boolean).join(' || ');
      // A new application to a company whose research was Blocked reopens it (Mohamed, 2026-12-08): the site may have
      // changed and the new posting may name a recruiter. The previous result stays in reason/notes and in the history.
      if (existing.status === 'Blocked' && added.length) {
        existing.status = 'Research required';
        existing.reason = `Reopened ${today()} for ${added.join(',')}. Previously blocked: ${existing.reason || '(no reason)'}`.slice(0, 1500);
        history(db, { item_type: 'research', item_id: existing.research_id, action: 'research-reopened', by, via: 'tracker', details: `new application(s) ${added.join(',')}` });
      }
    }
    return { ok: true, existing: true, research_id: existing.research_id, status: existing.status };
  }
  const rec = { research_id: nextId(db, 'Contact_Research'), created: today(), company: name, company_key: key, app_ids: apps.map(a => a.app_id).join(','), status: 'Research required', official_site: '', careers_url: '', contact_ids: '', alternatives: '', sources: '', reason: '', draft_ids: '', updated: today(), by, notes };
  db.Contact_Research.push(rec);
  history(db, { item_type: 'research', item_id: rec.research_id, action: 'research-opened', by, via: 'tracker', details: `${name}${rec.app_ids ? ` (${rec.app_ids})` : ''}` });
  return { ok: true, research_id: rec.research_id, status: rec.status };
}
// A lead from an e-mail the employer sent Mohamed (e.g. the confirmation after a submission): a recruiter's name or a
// company address. It is NOT a verified contact: it reopens/keeps the research open so the HR agent checks it
// (Mohamed, 2026-12-08). No-reply addresses are never leads. Each lead is recorded once.
export const NOREPLY = /(^|[._+-])(no-?reply|do-?not-?reply|notifications?|notifiche|mailer-daemon|postmaster|bounces?|alerts?)([._+-]|@)/i;
export function addResearchLead(db, { app_id, address = '', name = '', subject = '', date = '', source = 'e-mail', by = 'jobpilot' }) {
  const app = find(db, 'Applications', app_id); if (!app) fail(`${app_id} not found`);
  const addr = String(address || '').trim().toLowerCase();
  const usableAddr = addr && !NOREPLY.test(addr) ? addr : '';
  const lead = [name && `name "${String(name).slice(0, 80)}"`, usableAddr && `address ${usableAddr}`].filter(Boolean).join(', ');
  if (!lead) return { ok: true, skipped: 'no usable name or address (no-reply sender)' };
  const o = openResearch(db, { app_ids: [app_id], by });
  const r = find(db, 'Contact_Research', o.research_id);
  if (String(r.notes || '').includes(`LEAD ${lead}`)) return { ok: true, research_id: r.research_id, duplicate: true };
  r.notes = [r.notes, `LEAD ${lead} (from ${source} "${String(subject).slice(0, 120)}" ${date}; check it on the company's own site before use)`].filter(Boolean).join(' || ');
  if (r.status === 'Blocked') { r.status = 'Research required'; r.reason = `Reopened ${today()}: new lead. Previously blocked: ${r.reason || '(no reason)'}`.slice(0, 1500); }
  r.updated = today();
  history(db, { item_type: 'research', item_id: r.research_id, action: 'research-lead', by, via: 'jobpilot', details: lead });
  return { ok: true, research_id: r.research_id, lead, status: r.status };
}
export function updateResearch(db, { id, by = 'agent', ...f }) {
  const r = find(db, 'Contact_Research', id); if (!r) fail(`${id} not found`);
  if (r.status === 'Discarded') fail(`${id} was discarded by Mohamed`);
  if (f.status && !STATUS.research.includes(f.status)) fail(`status must be one of: ${STATUS.research.join(', ')}`);
  if (f.status === 'Discarded') fail('Only Mohamed can discard a research record (JobPilot or "discard")');
  for (const k of ['official_site', 'careers_url', 'alternatives', 'sources', 'reason', 'notes']) if (f[k] !== undefined && f[k] !== '') r[k] = k === 'notes' ? [r.notes, f.notes].filter(Boolean).join(' || ') : String(f[k]);
  if (f.contact_ids) { for (const c of splitIds(f.contact_ids)) if (!find(db, 'Contacts', c)) fail(`${c} not found`); r.contact_ids = joinIds(splitIds(r.contact_ids), splitIds(f.contact_ids)); }
  if (f.app_ids) r.app_ids = joinIds(splitIds(r.app_ids), splitIds(f.app_ids));
  if (f.draft_ids) r.draft_ids = joinIds(splitIds(r.draft_ids), splitIds(f.draft_ids));
  const status = f.status || r.status;
  if (status === 'Contact found') {
    const ok = splitIds(r.contact_ids).map(c => find(db, 'Contacts', c)).filter(c => c && RECRUITMENT_PURPOSES.includes(c.contact_purpose) && String(c.info_source || '').trim() && ((c.email_verification === 'verified' && c.email) || linkedinUrl(c.linkedin_url)));
    if (!ok.length) fail('"Contact found" needs at least one recruitment contact with its source: a verified e-mail, or the recruiter LinkedIn profile (add-contact first)');
  }
  if (status === 'Blocked' && !String(r.reason || '').trim()) fail('"Blocked" needs a reason (what was checked and why no permitted channel exists)');
  if (['Contact found', 'Blocked'].includes(status) && !String(r.sources || '').trim()) fail(`"${status}" needs the sources checked (URLs)`);
  const before = r.status; r.status = status; r.updated = today(); r.by = by;
  history(db, { item_type: 'research', item_id: id, action: 'research-updated', by, via: 'tracker', details: [`${before} -> ${status}`, r.reason && `reason: ${r.reason}`, r.contact_ids && `contacts: ${r.contact_ids}`].filter(Boolean).join(' | ').slice(0, 1500) });
  return { ok: true, research_id: id, status, contact_ids: r.contact_ids };
}
// Mohamed removes an e-mail draft or a research record he finds pointless. Nothing is deleted from disk: the record is
// kept with status Discarded and its history (it can no longer be approved or sent).
export function discardItem(db, { id, reason = '', via = 'orchestrator', instruction = '' }) {
  if (unattended()) fail('Discarding is disabled in unattended runs');
  if (!String(instruction).trim()) fail("instruction is required: Mohamed's own decision");
  const sheet = sheetOf(id);
  if (sheet === 'Outbox') {
    const d = find(db, 'Outbox', id); if (!d) fail(`${id} not found`);
    if (!isMessageDraft(d)) fail(`${id} is part of application ${d.app_id}; reject the application instead.`);
    if (['Sent by user', 'Discarded'].includes(d.status)) fail(`${id} is ${d.status}; nothing to discard.`);
    preChange(`before-discard-${id}`);
    const before = d.status; d.status = 'Discarded';
    d.notes = [d.notes, `[${today()}] discarded by Mohamed${reason ? `: ${reason}` : ''}`].filter(Boolean).join(' || ');
    history(db, { item_type: 'email', item_id: id, action: 'discarded', by: 'Mohamed', via, version: d.version, details: [instruction, `was ${before}`, reason && `reason: ${reason}`].filter(Boolean).join(' | ') });
    return { ok: true, id, status: d.status };
  }
  if (sheet === 'Contact_Research') {
    const r = find(db, 'Contact_Research', id); if (!r) fail(`${id} not found`);
    if (r.status === 'Discarded') fail(`${id} is already discarded`);
    preChange(`before-discard-${id}`);
    const before = r.status; r.status = 'Discarded'; r.updated = today();
    r.notes = [r.notes, `[${today()}] discarded by Mohamed${reason ? `: ${reason}` : ''}`].filter(Boolean).join(' || ');
    history(db, { item_type: 'research', item_id: id, action: 'discarded', by: 'Mohamed', via, details: [instruction, `was ${before}`, reason && `reason: ${reason}`].filter(Boolean).join(' | ') });
    return { ok: true, id, status: r.status };
  }
  fail('Only e-mail drafts (D-) and research records (R-) can be discarded');
}

// ------------------------------------------------------------------ manual submission (Mohamed applied HIMSELF)
// For portals where automated submission is prohibited or unsupported (iProgrammatori, LinkedIn, Indeed, ...):
// Mohamed submits on the original website and records the FACT here. No package approval is needed, because
// nothing was sent by the system: this only records what Mohamed did. Never in unattended (agent) runs, and
// always with Mohamed's own words. The id can be an application (A-) or a vacancy (V-, an application is created).
export const PRE_SUBMIT_APP_STATUSES = ['Draft', 'Awaiting approval', 'Approved'];
export const manualChannel = (platform) => `Manual - ${platform || 'portal'}`;
export function recordManualSubmission(db, { id, date = today(), channel = '', via = 'orchestrator', instruction = '', evidence = '' }) {
  if (unattended()) fail('Recording a submission is disabled in unattended runs');
  if (!String(instruction).trim()) fail('instruction is required: Mohamed\'s own confirmation that he submitted it');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail('date must be YYYY-MM-DD');
  if (date > today()) fail('The submission date cannot be in the future');
  let a;
  if (String(id).startsWith('V-')) {
    const v = find(db, 'Vacancies', id); if (!v) fail(`${id} not found`);
    a = db.Applications.find(x => x.vacancy_id === v.vacancy_id);
    if (!a) {
      const chk = duplicateCheck(db, v);
      if (chk.verdict === 'BLOCK') fail('Duplicate application blocked', chk);
      a = { app_id: nextId(db, 'Applications'), vacancy_id: v.vacancy_id, company: v.company, title: v.title, location: v.location, work_mode: v.work_mode, source: v.source, url: v.url, date_confidence: 'missing', cv_version: '', cover_letter: '', status: 'Draft', status_date: today(), followups_sent: 0, origin: `mohamed:${via}`, company_key: v.company_key, url_key: v.url_key, notes: chk.verdict === 'WARN' ? 'DUP-WARN: ' + chk.reasons.join(' | ') : '' };
      db.Applications.push(a);
    }
  } else a = find(db, 'Applications', id);
  if (!a) fail(`${id} not found`);
  if (!PRE_SUBMIT_APP_STATUSES.includes(a.status)) fail(`${a.app_id} is already "${a.status}"; a submission is recorded only once.`, { status: a.status });
  preChange(`before-manual-submitted-${a.app_id}`);
  Object.assign(a, { status: 'Applied', applied_date: date, date_confidence: 'exact', status_date: today(), channel: manualChannel(channel || a.source), followups_sent: a.followups_sent || 0 });
  Object.assign(a, computeNextAction(a));
  // Package drafts that were never approved: kept on disk with their history, closed as Superseded (not "sent").
  const touched = [];
  for (const p of db.Outbox.filter(x => x.app_id === a.app_id && PACKAGE_KINDS.includes(x.kind) && ['Draft', 'Awaiting approval'].includes(x.status))) {
    p.status = 'Superseded'; p.notes = [p.notes, `[${today()}] application submitted manually by Mohamed on the portal; this draft was not approved in the system`].filter(Boolean).join(' || ');
    touched.push(p.draft_id);
  }
  const v = find(db, 'Vacancies', a.vacancy_id); if (v) { v.status = 'Applied'; v.user_decision = v.user_decision || 'applied'; }
  const research = openResearch(db, { app_ids: [a.app_id], by: via });   // employer contact research starts at submission
  db.Interactions.push({ interaction_id: nextId(db, 'Interactions'), date, app_id: a.app_id, type: 'application', direction: 'out', summary: `Submitted manually by Mohamed via ${a.channel}${evidence ? ` (${String(evidence).slice(0, 200)})` : ''}`, outcome: '', created_by: via, origin: 'manual-submission' });
  history(db, { item_type: 'application', item_id: a.app_id, action: 'submitted', by: 'Mohamed', via, details: ['method Manual', instruction, `channel ${a.channel}`, evidence && `evidence: ${evidence}`, touched.length && `superseded drafts: ${touched.join(',')}`].filter(Boolean).join(' | ').slice(0, 1500) });
  log(db, { agent: via, action: 'manual-submission', entity: 'Applications', entity_id: a.app_id, details: `${a.company} | ${a.title} | ${date}` });
  return { ok: true, method: 'manual', app: { app_id: a.app_id, status: a.status, applied_date: date, channel: a.channel, next_action: a.next_action, next_action_date: a.next_action_date }, superseded: touched, research_id: research.research_id };
}

// ------------------------------------------------------------------ task board (avoid duplicate work)
const STALE_TASK_HOURS = 6;
export function claimTask(db, { type, subject_id = '', agent, parent = '' }) {
  if (!type || !agent) fail('type and agent are required');
  const now = Date.now();
  const open = db.Tasks.find(t => t.type === type && t.subject_id === subject_id && t.status === 'claimed');
  if (open) {
    const age = (now - new Date(String(open.claimed_at).replace(' ', 'T')).getTime()) / 3600000;
    if (age < STALE_TASK_HOURS) return { ok: false, duplicate: true, existing: open.task_id, agent: open.agent, error: `Already claimed by ${open.agent} (${open.task_id}) at ${open.claimed_at}. Do not duplicate this work.` };
    open.status = 'failed'; open.result = `stale claim released after ${STALE_TASK_HOURS}h`; open.finished_at = localStamp();
  }
  const t = { task_id: nextId(db, 'Tasks'), type, subject_id, agent, status: 'claimed', claimed_at: localStamp(), finished_at: '', parent_task: parent, result: '' };
  db.Tasks.push(t);
  return { ok: true, task_id: t.task_id };
}
export function finishTask(db, { id, status = 'done', result = '' }) {
  const t = find(db, 'Tasks', id); if (!t) fail(`${id} not found`);
  if (!['done', 'failed', 'cancelled'].includes(status)) fail('status must be done|failed|cancelled');
  Object.assign(t, { status, result, finished_at: localStamp() });
  return { ok: true, task_id: id, status };
}

// ------------------------------------------------------------------ cards
function packageOf(db, appId) {
  const drafts = db.Outbox.filter(x => x.app_id === appId && PACKAGE_KINDS.includes(x.kind)).sort((a, b) => (a.draft_id < b.draft_id ? 1 : -1));
  const active = drafts.find(x => ACTIVE_DRAFT_STATUSES.includes(x.status) || x.status === 'Sent by user') || drafts[0];
  const dir = active ? path.dirname(resolvePath(active.file)) : '';
  const fileIn = (n) => (dir && fs.existsSync(path.join(dir, n)) ? path.join(dir, n) : '');
  return { letter: active, dir, tailoring: fileIn('cv-tailoring.md'), submission: fileIn('submission.md') };
}
function cvFile(db, version) {
  if (!version) return null;
  const doc = db.Documents.find(d => d.name === version || d.version === version);
  if (doc?.path && fs.existsSync(resolvePath(doc.path))) return resolvePath(doc.path);
  const f = path.join(ROOT, 'profile', 'originals', `${version}.pdf`);
  return fs.existsSync(f) ? f : null;
}
function cvPath(db, version) {
  const f = cvFile(db, version);
  return f ? relPath(f) : '(CV file not found: check cv_version)';
}
const lastHistory = (db, ids, n = 6) => db.Review_History.filter(h => ids.includes(h.item_id)).slice(-n).map(h => `${h.timestamp} ${h.action} by ${h.by}${h.via ? ` (${h.via})` : ''}${h.version ? ` v${h.version}` : ''}${h.details ? `: ${h.details}` : ''}`);
const strip = (s) => String(s || '').replace(/^#+\s.*$/m, '').trim();

export function card(db, id) {
  const sheet = sheetOf(id);
  if (sheet === 'Applications') return appCard(db, id);
  if (sheet === 'Outbox') { const d = find(db, 'Outbox', id); if (d && PACKAGE_KINDS.includes(d.kind)) return appCard(db, d.app_id); return emailCard(db, id); }
  if (sheet === 'Vacancies') return vacancyCard(db, id);
  fail(`No review card for ${id}`);
}
function vacancyCard(db, id) {
  const v = find(db, 'Vacancies', id); if (!v) fail(`${id} not found`);
  const chk = duplicateCheck(db, v);
  const lines = [
    `VACANCY ${v.vacancy_id} · ${v.status}${v.user_decision ? ` · decision: ${v.user_decision}` : ''}`,
    `Company:   ${v.company}`, `Position:  ${v.title}`, `Location:  ${v.location || '-'} · ${v.work_mode || '-'}`,
    `Salary:    ${v.salary || 'not stated'}`, `Contract:  ${v.contract || 'not stated'}`, `Seniority: ${v.seniority || '-'}`,
    `Fit score: ${v.fit_score || '-'}: ${v.fit_reason || ''}`, `Gaps:      ${v.gaps || '-'}`,
    `URL:       ${v.url}`, `Verified:  ${v.verification} on ${v.verified_date || '-'}${v.verified_date && daysBetween(v.verified_date, today()) > 3 ? '  ⚠ older than 3 days, re-verify before applying' : ''}`,
    ...(chk.reasons.filter(r => !r.startsWith('Posting already in Vacancies')).map(r => `⚠ ${r}`)),
    '', 'Decision: approve (prepare application) · reject (reason) · skip',
  ];
  return { type: 'vacancy', id, text: lines.join('\n'), url: v.url };
}
function appCard(db, id) {
  const a = find(db, 'Applications', id); if (!a) fail(`${id} not found`);
  const v = find(db, 'Vacancies', a.vacancy_id) || {};
  const pkg = packageOf(db, id);
  const letter = pkg.letter ? readDraft(pkg.letter.file) : null;
  const others = db.Applications.filter(x => x.app_id !== id && x.company_key && x.company_key === a.company_key).map(x => `${x.app_id} "${x.title}" (${x.applied_date || 'no date'}, ${x.status})`);
  const placeholders = letter ? (letter.body.match(/\[DA COMPLETARE[^\]]*\]/g) || []) : [];
  const tailoring = pkg.tailoring ? strip(fs.readFileSync(pkg.tailoring, 'utf8')) : '(no cv-tailoring.md in the package: application-manager should add it)';
  const contents = packageContents(db, id);
  const ap = a.status === 'Approved' ? approvalStatus(db, id) : null;
  const pkgLines = [
    `Approval covers: ${contents.parts.map(p => p.role).join(' · ') || '(nothing yet)'} · target URL · package ${contents.hash}`,
    ...contents.missing.map(m => `⚠ Missing: ${m} (cannot be approved until it exists)`),
    ...(ap && !ap.valid ? [`⚠ APPROVAL NO LONGER VALID: ${ap.reason}`] : []),
  ];
  const lines = [
    `APPLICATION ${a.app_id} · ${a.status}${pkg.letter ? ` · cover letter ${pkg.letter.draft_id} v${pkg.letter.version || 1}` : ''}`,
    `Company:   ${a.company}`, `Position:  ${a.title}`, `URL:       ${a.url || v.url || '-'}`,
    `Salary:    ${v.salary || 'not stated'}`, `Location:  ${a.location || v.location || '-'} · ${a.work_mode || v.work_mode || '-'}`, `Contract:  ${v.contract || 'not stated'}`,
    `Fit score: ${v.fit_score || '-'}: ${v.fit_reason || ''}`, `Gaps:      ${v.gaps || '-'}`,
    `Verified:  ${v.verified_date || '-'}${v.verified_date && daysBetween(v.verified_date, today()) > 3 ? '  ⚠ re-verify before approving' : ''}`,
    ...(others.length ? [`⚠ Same company: ${others.join('; ')}`] : []),
    ...(placeholders.length ? [`⚠ ${placeholders.length} placeholder(s) to complete: ${[...new Set(placeholders)].join(' ')}`] : []),
    ...pkgLines,
    '', `── CV ── ${a.cv_version || '(not set)'} → ${cvPath(db, a.cv_version)}`, tailoring,
    '', '── COVER LETTER ──', letter ? letter.body : '(no cover letter registered)',
    ...(pkg.submission ? ['', `── HOW TO SUBMIT ── ${relPath(pkg.submission)}`] : []),
    ...(lastHistory(db, [id, pkg.letter?.draft_id].filter(Boolean)).length ? ['', '── HISTORY ──', ...lastHistory(db, [id, pkg.letter?.draft_id].filter(Boolean))] : []),
    '', 'Decision: approve · reject (reason) · edit (instruction) · skip',
  ];
  return { type: 'application', id, text: lines.join('\n'), url: a.url || v.url, file: pkg.letter?.file, draft_id: pkg.letter?.draft_id, body: letter?.body, subject: letter?.meta?.subject || `Candidatura - ${a.title}`, package_hash: contents.hash, package_parts: contents.parts, approval: ap };
}
function emailCard(db, id) {
  const d = find(db, 'Outbox', id); if (!d) fail(`${id} not found`);
  const { meta, body, hash } = readDraft(d.file);
  const a = d.app_id && find(db, 'Applications', String(d.app_id).split(',')[0].trim());
  const c = d.contact_id && find(db, 'Contacts', d.contact_id);
  const changed = d.status === 'Approved' && hash !== d.approved_hash;
  const lines = [
    `EMAIL ${d.draft_id} · ${d.kind} · ${d.status} · v${d.version || 1}${changed ? '  ⚠ edited after approval' : ''}`,
    `To:        ${meta.to || d.to || '(unknown)'}`, `Channel:   ${meta.channel || d.channel || '-'}`, `Subject:   ${meta.subject || d.subject || '-'}`,
    ...(a ? [`About:     ${String(d.app_id).includes(',') ? d.app_id + ' (one message covers all) · ' : ''}${a.app_id} · ${a.company} · ${a.title} · ${a.status}${a.applied_date ? ` · applied ${a.applied_date}` : ''} · follow-ups sent: ${a.followups_sent || 0}`] : []),
    ...(c ? [`Contact:   ${c.contact_id} ${c.name} (${c.role || '-'}) ${c.email || c.linkedin_url || ''}`] : []),
    ...(meta.warning ? [`⚠ ${meta.warning.replace(/^⚠\s*/, '')}`] : []),
    ...(isMessageDraft(d) && !['Sent by user', 'Discarded', 'Superseded'].includes(d.status) ? emailState(db, d).problems.map(p => `⚠ Not ready: ${p}`) : []),
    '', '── MESSAGE ──', body,
    ...(lastHistory(db, [id]).length ? ['', '── HISTORY ──', ...lastHistory(db, [id])] : []),
    '', 'Decision: approve · reject (reason) · edit (instruction) · skip',
  ];
  return { type: 'email', id, text: lines.join('\n'), file: d.file, body, subject: meta.subject || d.subject, to: meta.to || d.to, channel: meta.channel || d.channel };
}

// ------------------------------------------------------------------ queue + dashboard
export function queue(db, type = 'all') {
  const items = [];
  if (type === 'all' || type === 'vacancies')
    db.Vacancies.filter(v => v.status === 'Shortlisted' && !v.user_decision).sort((a, b) => Number(b.fit_score) - Number(a.fit_score))
      .forEach(v => items.push({ id: v.vacancy_id, type: 'vacancy', label: `${v.company}: ${v.title} (fit ${v.fit_score})` }));
  if (type === 'all' || type === 'applications')
    db.Applications.filter(a => ['Draft', 'Awaiting approval'].includes(a.status))
      .forEach(a => items.push({ id: a.app_id, type: 'application', label: `${a.company}: ${a.title}` }));
  if (type === 'all' || type === 'emails')
    db.Outbox.filter(d => d.status === 'Awaiting approval' && !PACKAGE_KINDS.includes(d.kind) && emailState(db, d).ready)
      .forEach(d => items.push({ id: d.draft_id, type: 'email', label: `${d.kind} → ${d.to || '?'}: ${d.subject}` }));
  return items;
}
export function waitingForMohamed(db) {
  return {
    approved_emails_to_send: db.Outbox.filter(d => d.status === 'Approved' && !PACKAGE_KINDS.includes(d.kind)).map(d => ({ id: d.draft_id, to: d.to, subject: d.subject })),
    approved_applications_to_submit: db.Applications.filter(a => a.status === 'Approved').map(a => ({ id: a.app_id, company: a.company, title: a.title, url: a.url })),
  };
}
export const noRecipient = (d) => !d.to || /unknown|da individuare/i.test(d.to);
const appLabel = (db, d) => { const ids = String(d.app_id || '').split(',').map(s => s.trim()).filter(Boolean); const a = ids[0] && find(db, 'Applications', ids[0]); return a ? `${a.company} (${ids.join('+')})` : (d.subject || d.draft_id); };
export function dashboard(db, ref = today()) {
  const recentDays = 14;
  const newVac = db.Vacancies.filter(v => v.verification === 'Verified' && v.verified_date && daysBetween(v.discovered_date || v.verified_date, ref) <= 1 && ['Verified', 'Shortlisted'].includes(v.status));
  const shortlistOpen = db.Vacancies.filter(v => v.status === 'Shortlisted' && !v.user_decision);
  const appsAwaiting = db.Applications.filter(a => ['Draft', 'Awaiting approval'].includes(a.status));
  const emailsAwaiting = db.Outbox.filter(d => d.status === 'Awaiting approval' && !PACKAGE_KINDS.includes(d.kind) && emailState(db, d).ready);
  const research = db.Contact_Research.filter(r => ['Research required', 'Research in progress'].includes(r.status));
  const covered = new Set(db.Outbox.filter(d => ACTIVE_DRAFT_STATUSES.includes(d.status)).flatMap(d => String(d.app_id || '').split(',')));
  const due = db.Applications.filter(a => !CLOSED_APP_STATUSES.includes(a.status) && !['Draft', 'Awaiting approval', 'Approved'].includes(a.status) && a.next_action_date && a.next_action_date <= ref && !covered.has(a.app_id));
  const responses = db.Interactions.filter(i => i.direction === 'in' && i.date && daysBetween(i.date, ref) <= recentDays);
  const live = db.Applications.filter(a => ['Screening', 'Assessment', 'Interview', 'Offer'].includes(a.status));
  const waiting = waitingForMohamed(db);
  const sec = (title, rows, n = rows.length, empty = '_none_') => [`## ${title} (${n})`, '', ...(rows.length ? rows : [empty]), ''];
  const md = [
    `# Job search dashboard: ${ref}`, '', `_Generated ${localStamp()}. Review: talk to the Orchestrator ("review next") or run \`node tools/review.mjs\`._`, '',
    ...sec('1. New verified vacancies (last 24h)', newVac.map(v => `- ${v.vacancy_id} · ${v.company}: ${v.title} · ${v.location || ''} ${v.work_mode || ''} · fit ${v.fit_score || '-'}${v.salary ? ` · ${v.salary}` : ''}`)),
    ...sec('   Shortlist awaiting your decision', shortlistOpen.map(v => `- ${v.vacancy_id} · ${v.company}: ${v.title} · fit ${v.fit_score}`)),
    ...sec('2. Applications awaiting approval', appsAwaiting.map(a => `- ${a.app_id} · ${a.company}: ${a.title} · ${a.status}`)),
    ...sec('3. Emails awaiting approval', [
      ...emailsAwaiting.filter(d => !noRecipient(d)).map(d => `- ${d.draft_id} · ${d.kind} · ${appLabel(db, d)} → **${String(d.to).split(/[,(]/)[0].trim()}** (${d.channel})`),
      ...(emailsAwaiting.some(noRecipient) ? [`- No recipient known yet (portal only), ${emailsAwaiting.filter(noRecipient).length}: ${emailsAwaiting.filter(noRecipient).map(d => `${d.draft_id} ${appLabel(db, d)}`).join(' · ')}`] : []),
    ], emailsAwaiting.length),
    ...sec('   Employer contact research still required', research.map(r => `- ${r.research_id} · ${r.company}${r.app_ids ? ` (${r.app_ids})` : ''} · ${r.status}`)),
    ...sec('   Approved, waiting for YOU to send/submit', [...waiting.approved_emails_to_send.map(e => `- ${e.id} → ${e.to}: ${e.subject}`), ...waiting.approved_applications_to_submit.map(a => `- ${a.id} · ${a.company}: ${a.title} → ${a.url}`)]),
    ...sec('4. Follow-ups / actions due (no draft yet)', due.map(a => `- ${a.app_id} · ${a.company}: ${a.next_action} (due ${a.next_action_date})`)),
    ...sec(`5. Recent responses (last ${recentDays} days) and live processes`, [...responses.map(i => `- ${i.date} · ${i.app_id} · ${i.type}: ${i.summary}`), ...live.map(a => `- ${a.app_id} · ${a.company}: ${a.title} · **${a.status}** (last contact ${a.last_contact_date || a.status_date || '?'})`)]),
  ].join('\n');
  return {
    md,
    counts: { new_vacancies: newVac.length, shortlist_open: shortlistOpen.length, applications_awaiting: appsAwaiting.length, emails_awaiting: emailsAwaiting.length, contact_research: research.length, to_send: waiting.approved_emails_to_send.length, to_submit: waiting.approved_applications_to_submit.length, due: due.length, recent_responses: responses.length, live_processes: live.length },
  };
}

// ------------------------------------------------------------------ LinkedIn message to the recruiter (no agent)
// Mohamed, 2026-12-12: "If I paste the url it should prepare the msg directly". He pastes the recruiter's LinkedIn
// profile from the posting ("Team di selezione" / "Meet the hiring team"); the contact is recorded with that source and
// the message is written from his e-mail style and the approved CV facts only. Nothing is sent: he approves it, copies
// it into LinkedIn himself, then clicks "Mark as sent".
const PUGLIA = /\b(puglia|apulia|bari|lecce|taranto|brindisi|foggia|barletta|andria|trani|bat|molfetta|monopoli|altamura|bisceglie|manfredonia|cerignola|san severo|bitonto|modugno|casarano|gallipoli|martina franca|fasano|ostuni)\b/i;
const portalOf = (a) => String(a.channel || a.source || '').replace(/^(manual|automated)\s*-\s*/i, '').replace(/\(.*?\)/g, '').trim();
const cityOf = (a) => String(a.location || '').split(/[,(/|]/)[0].replace(/\b(remote|da remoto|ibrido|hybrid|italia|italy)\b/gi, '').trim();
// Style v3 (Mohamed, 2026-12-12, approved after combining his two models and two reviews): "Gentile <full name>" (sent at
// any time of day), "appena" only when the application is at most 2 days old, what the project proves (a complete product,
// end to end) instead of a raw count, relocation "in tempi brevi" (available immediately per the CV), and a light invitation
// to talk instead of asking for a verdict. Short for mobile. Never "senior" or "Azure" as his skill; nothing invented: the
// reason sentence appears only when Mohamed types it. style "referral": a friendly note to an employee (not the hiring team).
const cleanCompany = (c) => String(c || '').split('|')[0].replace(/\s+-\s+client not named.*$/i, '').trim();
const cleanTitle = (t) => String(t || '').split('|')[0].trim();
export function nameFromLinkedIn(url) {
  const m = String(linkedinUrl(url)).match(/\/in\/([^/]+)\/$/); if (!m) return '';
  const parts = m[1].split('-').filter(p => /^[a-zà-ÿ]{2,}$/i.test(p));
  return parts.length >= 2 && m[1].includes('-') ? parts.map(p => p[0].toUpperCase() + p.slice(1)).join(' ') : '';
}
const NAME_TODO = '[DA COMPLETARE: nome]';
// The candidate's own details (name, website, proof sentence, home region) live in profile/linkedin-message.json, not in
// the code. Missing values become [TO COMPLETE ...] placeholders, which block "Mark as sent".
function messageProfile() {
  const f = path.join(ROOT, 'profile', 'linkedin-message.json');
  const p = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
  const todo = (x) => `[TO COMPLETE: ${x} in profile/linkedin-message.json]`;
  const lang = (l) => ({ proof: p[l]?.proof || todo(`${l}.proof`), stack: p[l]?.stack || todo(`${l}.stack`), home: p[l]?.home || '' });
  return { name: p.name || todo('name'), site: p.site || '', it: lang('it'), en: lang('en') };
}
export function linkedinMessageText({ a, apps = null, name = '', lang = 'it', reason = '', style = 'recruiter', ref = today() }) {
  const P = messageProfile(); const sig = [P.name, P.site].filter(Boolean).join('\n');
  const list = apps && apps.length ? apps : [a];
  const company = cleanCompany(a.company);
  const titles = list.map(x => cleanTitle(x.title));
  const roleIt = titles.length > 1 ? `per le posizioni di ${titles.slice(0, -1).join(', ')} e ${titles.at(-1)}` : `per la posizione di ${titles[0]}`;
  const roleEn = titles.length > 1 ? `for the ${titles.slice(0, -1).join(', ')} and ${titles.at(-1)} positions` : `for the ${titles[0]} position`;
  const city = cityOf(a);
  const remote = /remot/i.test(a.work_mode || '') || /full[- ]?remote|da remoto/i.test(a.location || '');
  const relocate = city && !remote && !PUGLIA.test(a.location || '');
  const just = a.applied_date && daysBetween(a.applied_date, ref) <= 2;
  name = String(name || '').trim();
  reason = String(reason || '').replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '');
  if (lang === 'en') {
    const hi = `Dear ${name || NAME_TODO},`;
    const extra = [reason && `What caught my attention in particular is ${reason}.`, relocate && P.en.home && `I live in ${P.en.home} and can relocate to ${city} at short notice.`].filter(Boolean).join(' ');
    const body = style === 'referral' ? [hi,
      `I saw that you work at ${company} and I have ${just ? 'just ' : ''}applied ${roleEn}.`, [P.en.proof, extra].filter(Boolean).join(' '),
      'If you have a moment, I would love to hear what it is like to work in your team. And if, after looking at my profile, you think it makes sense, I would be really grateful if you could mention my application to the people handling the selection.',
      'Thank you either way, and all the best,\n' + sig].join('\n\n')
    : [hi, `I have ${just ? 'just ' : ''}applied ${roleEn} at ${company} and wanted to introduce myself directly as well.`, [P.en.proof, extra].filter(Boolean).join(' '),
      'I would be glad to tell you more about my background: would you be open to a short call, online as well, in the coming days?',
      'Thank you for your time and all the best,\n' + sig].join('\n\n');
    const notes = [`Dear ${name || 'Sir/Madam'}, I have applied ${roleEn} at ${company}. ${P.en.stack}: I would be glad to connect. ${P.name}`, `Dear ${name || 'Sir/Madam'}, I have applied ${roleEn} at ${company}: I would be glad to connect. ${P.name}`];
    return { body, note: notes.find(n => n.length <= 200) || '' };
  }
  const hi = `Gentile ${name || NAME_TODO},`;
  const extra = [reason && `Mi ha colpito in particolare ${reason}.`, relocate && P.it.home && `Risiedo in ${P.it.home} e posso trasferirmi a ${city} in tempi brevi.`].filter(Boolean).join(' ');
  const body = style === 'referral' ? [hi,
    `ho visto che lavora in ${company} e mi sono ${just ? 'appena ' : ''}candidato ${roleIt}.`, [P.it.proof, extra].filter(Boolean).join(' '),
    'Se ha un momento, mi farebbe piacere sapere com’è lavorare nel vostro team. E se, dopo aver dato un’occhiata al mio profilo, lo ritenesse opportuno, le sarei davvero grato se potesse segnalare la mia candidatura a chi si occupa della selezione.',
    'Grazie in ogni caso per l’attenzione e buon lavoro,\n' + sig].join('\n\n')
  : [hi, `ho ${just ? 'appena ' : ''}inviato la mia candidatura ${roleIt} presso ${company} e desideravo presentarmi anche direttamente.`, [P.it.proof, extra].filter(Boolean).join(' '),
    'Mi farebbe piacere raccontarle meglio il mio percorso: le andrebbe un breve confronto, anche online, nei prossimi giorni?',
    'Grazie per l’attenzione e buon lavoro,\n' + sig].join('\n\n');
  const g = name ? `Gentile ${name}` : 'Salve';
  const short = P.it.stack.split(' (')[0];
  const notes = style === 'referral'
    ? [`${g}, ho visto che lavora in ${company}, dove mi sono candidato ${roleIt}. ${short}: sarei lieto di collegarmi. ${P.name}`, `${g}, mi sono candidato in ${company}: sarei lieto di collegarmi. ${P.name}`]
    : [`${g}, ho inviato la mia candidatura ${roleIt} presso ${company}. ${P.it.stack}: sarei lieto di collegarmi. ${P.name}`, `${g}, ho inviato la mia candidatura ${roleIt} presso ${company}: sarei lieto di collegarmi. ${P.name}`, `${g}, mi sono candidato in ${company}: sarei lieto di collegarmi. ${P.name}`];
  return { body, note: notes.find(n => n.length <= 200) || '' };
}
export function prepareLinkedInMessage(db, { app_id, url, name = '', reason = '', style = 'recruiter', also = [], via = 'jobpilot' }) {
  if (!['recruiter', 'referral'].includes(style)) fail('style must be recruiter|referral');
  const a = find(db, 'Applications', app_id); if (!a) fail(`${app_id} not found`);
  if (PRE_SUBMIT_APP_STATUSES.includes(a.status) || CLOSED_APP_STATUSES.includes(a.status)) fail(`${app_id} is "${a.status}": a follow-up message is prepared only for a submitted, open application.`);
  const li = linkedinUrl(url); if (!li) fail('Paste the recruiter\'s LinkedIn profile link (https://www.linkedin.com/in/...).');
  name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 80) || nameFromLinkedIn(url);
  const extra = (also || []).map(id => find(db, 'Applications', id) || fail(`${id} not found`));
  // no duplicate follow-ups: one active follow-up per application, whatever the channel
  // Mohamed, 2026-12-15: a referral request (someone who works there) is its own kind, next to the one follow-up to the
  // recruiter: one active referral message per person, never counted as a follow-up.
  const kind = style === 'referral' ? 'referral' : Number(a.followups_sent || 0) >= 1 ? 'followup2' : 'followup1';
  const sameKinds = kind === 'referral' ? ['referral'] : ['followup1', 'followup2'];
  const active = db.Outbox.find(x => appIdsOf(x).includes(app_id) && sameKinds.includes(x.kind) && (kind !== 'referral' || (isLinkedInDraft(x) && linkedinUrl(readDraft(x.file).meta.linkedin) === li)) && [...ACTIVE_DRAFT_STATUSES, 'Research required'].includes(x.status));
  if (active && isLinkedInDraft(active) && linkedinUrl(readDraft(active.file).meta.linkedin) === li) return { ok: true, existing: active.draft_id, draft_id: active.draft_id };
  if (active) fail(`A follow-up for ${app_id} already exists (${active.draft_id}, ${active.channel || '-'}, ${active.status}). Delete it in E-mails first if you prefer to write to the recruiter on LinkedIn.`, { existing: active.draft_id });
  preChange(`before-linkedin-${app_id}`);
  // contact: the recruiter Mohamed found on the posting (source recorded, nothing guessed)
  let c = db.Contacts.find(x => linkedinUrl(x.linkedin_url) === li);
  if (!c) {
    c = { contact_id: nextId(db, 'Contacts'), name, company: a.company, role: style === 'referral' ? 'Works at the company (not the hiring team): possible referral' : 'Recruiter / hiring team (LinkedIn posting)', city: '', linkedin_url: li, email: '', phone: '', related_app_ids: app_id, related_url: a.url || '', outreach_status: '', outreach_date: '', info_source: `Mohamed, ${today()}: recruiter shown on the LinkedIn job posting${a.url ? ` (${a.url})` : ''}, profile pasted in JobPilot`, origin: `mohamed:${via}`, notes: '', company_key: a.company_key || companyKey(a.company), email_verification: '', contact_purpose: style === 'referral' ? 'other' : 'hr-person' };
    db.Contacts.push(c);
  } else {
    if (name && !c.name) c.name = name;
    c.related_app_ids = joinIds(splitIds(c.related_app_ids), [app_id], extra.map(x => x.app_id));
    if (!c.contact_purpose) c.contact_purpose = 'hr-person';
  }
  a.contact_ids = joinIds(splitIds(a.contact_ids), [c.contact_id]);
  const lang = /CV_EN/i.test(a.cv_version || '') ? 'en' : 'it';
  const { body, note } = linkedinMessageText({ a, apps: [a, ...extra], name: name || c.name, lang, style, reason: String(reason || '').slice(0, 200) });
  const slug = String(a.company_key || companyKey(a.company) || 'company').replace(/[^a-z0-9]+/gi, '-').toLowerCase().slice(0, 40);
  // never overwrite another message file (2026-12-15: a referral prepared the same day as the recruiter message)
  const base = `outbox/followups/${today()}/${app_id}-${slug}-linkedin${kind === 'referral' ? '-referral-' + c.contact_id : ''}`;
  let file = `${base}.md`; for (let i = 2; fs.existsSync(resolvePath(file)); i++) file = `${base}-${i}.md`;
  fs.mkdirSync(path.dirname(resolvePath(file)), { recursive: true });
  const allIds = [app_id, ...extra.map(x => x.app_id)].join(',');
  const meta = { kind, app_id: allIds, contact_id: c.contact_id, channel: LINKEDIN_CHANNEL, to: `${name || c.name || 'Recruiter'} <${li}>`, linkedin: li, subject: `(LinkedIn message) ${a.title}`, lang, ...(note ? { connect_note: note } : {}), note: 'LinkedIn: JobPilot does not send it. After approval: copy the text, send it yourself on LinkedIn (if you are not connected yet, send the connection request with the short note), then click "Mark as sent".' };
  writeDraft(file, meta, body + '\n');
  const r = addDraft(db, { file, kind, app_id: allIds, contact_id: c.contact_id, channel: LINKEDIN_CHANNEL, to: meta.to, subject: meta.subject }, { agent: via });
  // the employer research is answered: the recruiter is known (no agent time spent looking for an e-mail address)
  const research = researchFor(db, { app_id, draft_id: r.draft_id });
  if (style !== 'referral' && research && !['Contact found', 'Discarded'].includes(research.status)) {
    updateResearch(db, { id: research.research_id, by: via, status: 'Contact found', contact_ids: c.contact_id, draft_ids: r.draft_id, sources: research.sources || a.url || li, reason: `Recruiter on LinkedIn given by Mohamed (${c.contact_id}); follow-up by LinkedIn message ${r.draft_id}` });
  }
  history(db, { item_type: 'email', item_id: r.draft_id, action: 'prepared', by: 'jobpilot', via, details: `LinkedIn message to ${c.contact_id} ${li} for ${app_id}, prepared on Mohamed's request (profile pasted in JobPilot)` });
  return { ok: true, draft_id: r.draft_id, contact_id: c.contact_id, research_id: research?.research_id || null };
}
