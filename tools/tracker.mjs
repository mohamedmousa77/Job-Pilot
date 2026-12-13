#!/usr/bin/env node
// JobSearch tracker CLI. The ONLY way agents read/write the shared tracker.
// Usage: node tools/tracker.mjs <command> [--flags]   (output: JSON)
// Run `node tools/tracker.mjs help` for the command list.
import fs from 'node:fs';
import path from 'node:path';
import {
  history,
  ROOT, TRACKER, SHEETS, STATUS, OPEN_APP_STATUSES, CLOSED_APP_STATUSES, load, transact, nextId, log,
  duplicateCheck, companyKey, urlKey, computeNextAction, today, daysBetween, localStamp, dailyBackup, withLock, backupNow, listBackups, verifyBackup, diskStatus,
} from './lib/store.mjs';
import { addDraft, reviseDraft, decide, markSent, markSubmitted, recordManualSubmission, openResearch, updateResearch, addResearchLead, discardItem, emailState, CONTACT_PURPOSES, claimTask, finishTask, card, queue, dashboard, waitingForMohamed } from './lib/review-core.mjs';

const [, , cmd, ...rest] = process.argv;
const args = {}; const sets = [];
for (let i = 0; i < rest.length; i++) {
  const a = rest[i];
  if (a.startsWith('--')) {
    const k = a.slice(2); const v = (rest[i + 1] === undefined || rest[i + 1].startsWith('--')) ? true : rest[++i];
    if (k === 'set') sets.push(v); else args[k] = v;
  }
}
const agent = args.agent || 'cli';
const actor = args.agent || 'orchestrator'; // decisions and revisions without --agent come from the Orchestrator session
const out = (o) => { console.log(JSON.stringify(o, null, 2)); };
class Refusal extends Error { constructor(msg, extra) { super(msg); this.extra = extra; } }
const fail = (msg, extra = {}) => { throw new Refusal(msg, extra); };
const parseJson = (s, what) => { try { return JSON.parse(s); } catch (e) { fail(`Invalid JSON for ${what}: ${e.message}`); } };
const find = (db, sheet, id) => db[sheet].find(r => r[SHEETS[sheet].id] === id);
const sheetOf = (id) => ({ V: 'Vacancies', A: 'Applications', C: 'Contacts', I: 'Interactions', P: 'Approvals', D: 'Outbox', F: 'Documents', T: 'Tasks', H: 'Review_History', R: 'Contact_Research' })[String(id).split('-')[0]];

function hasApproval(db, subjectId) {
  return db.Approvals.find(p => p.subject_id === subjectId && p.decision === 'approved');
}
function guardSet(db, sheet, rec, key, value) {
  if (['company_key', 'url_key', SHEETS[sheet].id].includes(key)) fail(`Field ${key} is managed by the tracker`);
  if (!SHEETS[sheet].cols.includes(key) && !(db._extraCols[sheet] || []).includes(key)) fail(`Unknown field ${key} in ${sheet}`);
  if (key === 'status') {
    if (sheet === 'Contact_Research') fail('Research status changes go through research-update (or discard by Mohamed)');
    const allowed = { Vacancies: STATUS.vacancy, Applications: STATUS.application, Outbox: STATUS.outbox }[sheet];
    if (allowed && !allowed.includes(value)) fail(`Invalid status "${value}" for ${sheet}. Allowed: ${allowed.join(', ')}`);
    // Approved / Applied only through approve / mark-submitted (package hash checked, C2): never through a plain update.
    if (sheet === 'Applications' && ['Approved', 'Applied'].includes(value) && !String(rec.origin || '').startsWith('legacy'))
      fail(`APPROVAL GATE: ${rec.app_id}: status "${value}" can only be set with "approve" (Mohamed's explicit decision) or "mark-submitted" (approved package, unchanged).`);
    if (sheet === 'Outbox' && ['Approved', 'Sent by user', 'Rejected by Mohamed', 'Awaiting approval', 'Research required', 'Discarded'].includes(value))
      fail(`Draft status "${value}" can only be set through the review commands (approve / reject / mark-sent / revise-draft).`);
    if (sheet === 'Applications' && value === 'Declined by Mohamed') fail('Use: reject --id ... --instruction ...');
  }
  if (['Review_History', 'Approvals', 'Tasks'].includes(sheet)) fail(`${sheet} records cannot be edited`);
  // The ORIGINAL publication date is kept forever; a later update of the posting goes into updated_date.
  if (sheet === 'Vacancies' && key === 'posting_date' && rec.posting_date && String(rec.posting_date) !== value)
    fail(`${rec.vacancy_id}: posting_date is the original publication date (${rec.posting_date}) and is never overwritten. Put a later update date in updated_date.`);
  if (sheet === 'Vacancies' && key === 'apply_method' && value && !['portal-manual', 'portal-automated', 'email', 'unknown'].includes(value)) fail('apply_method must be portal-manual | portal-automated | email | unknown');
  if (sheet === 'Contacts' && key === 'email_verification' && value && !['verified', 'uncertain'].includes(value)) fail('email_verification must be verified | uncertain');
  if (sheet === 'Contacts' && key === 'contact_purpose' && value && !CONTACT_PURPOSES.includes(value)) fail(`contact_purpose must be one of: ${CONTACT_PURPOSES.join(' | ')}`);
  if (sheet === 'Applications' && key === 'approval_id') fail('Field approval_id is managed by the review workflow');
  if (sheet === 'Outbox' && ['approved_hash', 'body_hash', 'version', 'approval_id', 'sent_date', 'file'].includes(key)) fail(`Field ${key} is managed by the review workflow`);
}

function pendingDraftApps(db) {
  const set = new Map();
  for (const d of db.Outbox.filter(d => ['Awaiting approval', 'Approved'].includes(d.status))) {
    const txt = `${d.app_id || ''} ${d.subject || ''}`;
    for (const m of txt.matchAll(/A-(\d{4})(?:\s*(?:\.\.|–|-|to)\s*A-(\d{4}))?/g)) {
      const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
      for (let i = a; i <= b; i++) set.set(`A-${String(i).padStart(4, '0')}`, d.draft_id);
    }
  }
  return set;
}

const HELP = `
Commands (all output JSON):
  init                                   create the tracker if missing
  check --company C --title T --url U    duplicate check -> OK | WARN | BLOCK
  add-vacancy --json '{...}'             add a discovered vacancy (dedupe enforced)
  update --id X-0001 --set k=v [--set k=v ...] [--note "..."]
  create-application --vacancy V-0001 [--cv name] [--cover file]   -> Draft
  request-approval --id A-0001|D-0001    mark Awaiting approval
  --- review workflow (decisions ONLY when Mohamed explicitly decided; disabled in scheduled runs) ---
  queue [--type all|vacancies|applications|emails]   items waiting for Mohamed's review
  card --id A-0001|D-0001|V-0001 [--json]  full review card (application: details+CV+cover letter; email: to/subject/body)
  approve --id X --instruction "Mohamed's words"     approves the exact current version (content hash)
  reject  --id X --instruction "Mohamed's words" [--reason R]
  revise-draft --id D-0001 --reason R [--requested-by Mohamed]   record an edit (new version; approval reset)
  mark-sent --id D-0001 [--date D]        Mohamed sent an approved message himself (must be unchanged since approval)
  mark-submitted --id A-0001 [--date D] [--channel X]   Mohamed submitted an approved application (alias mark-applied)
  record-manual-submission --id A-0001|V-0001 --date D --instruction "Mohamed's words" [--channel X] [--evidence E]
                                          Mohamed submitted it HIMSELF on a manual-only portal (no package approval needed)
  dashboard [--json]                      daily dashboard (also writes reports/dashboard.md)
  history [--id X] [--action A] [--limit N]   approvals, rejections, edits, sends, submissions
  --- coordination ---
  claim-task --type T --subject ID        claim work before doing it (refused if another agent holds it)
  finish-task --id T-0001 [--status done|failed|cancelled] [--result R]
  tasks [--status claimed]
  history-note --item X --action A [--type document|profile] [--details D]   record a change made outside the tracker
  update ... --expect k=v                 refuse the update if the record changed meanwhile (conflict guard)
  add-contact --json '{...}'             (real contacts only, with info_source)
  log-interaction --json '{...}'
  add-draft --json '{"file":"outbox/...md","kind":"followup1","app_id":"A-0001"}'   ONE message per file (header: to, channel, subject); never sent by agents
                                          e-mail drafts need a VERIFIED recruitment recipient (a Contacts record: email_verification
                                          verified, contact_purpose recruitment|hr-person, info_source); the approved CV is attached by default
  --- employer contact research (one record per company; starts at submission) ---
  research-open --app A-0001[,A-0002] [--company C]   open (or reuse) the company's research record -> Research required
                                          (a new application to a company whose research is Blocked reopens it)
  research-lead --app A-0001 [--address A] [--name N] [--subject S] [--date D] [--source S]
                                          a lead from an employer e-mail (not verified; reopens Blocked research; no-reply ignored)
  research-update --id R-0001 [--status "Research in progress|Blocked|Contact found"] [--official-site U] [--careers-url U]
                  [--contact-ids C-0001] [--alternatives "form: URL; LinkedIn: URL"] [--sources "URL; URL"] [--reason R] [--draft-ids D-0001]
  email-state --id D-0001                 readiness of an e-mail: state + every reason it is not Ready for Approval
  discard --id D-0001|R-0001 --instruction "Mohamed's words" [--reason R]   Mohamed removes a pointless draft/record (kept as Discarded)
  refresh                                recompute next actions for open applications
  due [--date YYYY-MM-DD]                follow-ups / actions due
  shortlist [--min 60] [--max 12]        build today's shortlist (sheet + reports/shortlists/DATE.md)
  stats                                  funnel + response metrics
  audit                                  data-quality report (duplicates, missing fields, stale)
  list --sheet S [--status X] [--limit N] [--fields a,b]
  get --id X-0001
  log --action A [--details D] [--task T]
  backup [--reason R]                    timestamped tracker backup now (verified; backups are never deleted automatically)
  backups                                list tracker backups (size, reason, sha256) + disk space
  verify-backups [--file F]              re-hash and re-open backups (all, or one file)
Common flags: --agent <name> (who is acting, recorded in Activity_Log), --task <task_id>
Tracker: ${TRACKER}`;

async function main() {
  switch (cmd) {
    case undefined: case 'help': console.log(HELP); return;

    case 'init': {
      if (fs.existsSync(TRACKER)) return out({ ok: true, note: 'exists', tracker: TRACKER });
      await transact(db => { log(db, { agent, action: 'init', details: 'Tracker created' }); });
      return out({ ok: true, created: TRACKER });
    }

    case 'check': {
      const db = await load();
      return out({ ok: true, ...duplicateCheck(db, { company: args.company, title: args.title, url: args.url }) });
    }

    case 'add-vacancy': {
      const v = parseJson(args.json, 'vacancy');
      for (const k of ['company', 'title', 'url', 'source']) if (!v[k]) fail(`Missing required field: ${k}`);
      if (!/^https?:\/\//.test(v.url)) fail('url must be the real posting URL (http/https)');
      const res = await transact(db => {
        const chk = duplicateCheck(db, v);
        if (chk.verdict === 'BLOCK') { log(db, { agent, task_id: args.task, action: 'vacancy-blocked', entity: 'Vacancies', details: chk.reasons.join(' | ') }); return { ok: false, blocked: true, ...chk }; }
        const existing = chk.url_key && db.Vacancies.find(x => x.url_key === chk.url_key);
        if (existing) {
          if (v.verified_date) { existing.verified_date = v.verified_date; existing.verification = v.verification || existing.verification; }
          // rediscovery never makes an old posting look new: posting_date (original publication) is only filled if it was empty
          if (v.posting_date && !existing.posting_date) existing.posting_date = v.posting_date;
          if (v.updated_date && v.updated_date !== existing.posting_date) existing.updated_date = v.updated_date;
          if (v.apply_method && !existing.apply_method) existing.apply_method = v.apply_method;
          if (v.verification === 'Expired' && !['Applied', 'Approved'].includes(existing.status)) existing.status = 'Expired';
          log(db, { agent, task_id: args.task, action: 'vacancy-seen-again', entity: 'Vacancies', entity_id: existing.vacancy_id });
          return { ok: true, existing: existing.vacancy_id, note: 'Posting already tracked; verification date refreshed if provided', ...chk };
        }
        const rec = {};
        for (const c of SHEETS.Vacancies.cols) rec[c] = v[c] ?? '';
        rec.vacancy_id = nextId(db, 'Vacancies');
        rec.discovered_date = v.discovered_date || today();
        rec.company_key = chk.company_key; rec.url_key = chk.url_key;
        rec.status = v.status || (v.verification === 'Verified' ? 'Verified' : 'Discovered');
        if (rec.verification === 'Expired') rec.status = 'Expired';
        else if (rec.status !== 'Discovered' && rec.verification !== 'Verified') rec.status = 'Discovered';
        rec.origin = v.origin || `agent:${agent}`;
        if (chk.verdict === 'WARN') rec.notes = [rec.notes, 'DUP-WARN: ' + chk.reasons.join(' | ')].filter(Boolean).join(' || ');
        db.Vacancies.push(rec);
        log(db, { agent, task_id: args.task, action: 'add-vacancy', entity: 'Vacancies', entity_id: rec.vacancy_id, details: `${rec.company} | ${rec.title} | ${chk.verdict}` });
        return { ok: true, vacancy_id: rec.vacancy_id, ...chk };
      });
      return out(res);
    }

    case 'update': {
      const id = args.id; const sheet = sheetOf(id); if (!sheet) fail('Unknown id prefix');
      const res = await transact(db => {
        const rec = find(db, sheet, id); if (!rec) fail(`${id} not found`);
        for (const e of [].concat(args.expect || []).filter(x => x !== true)) {
          const i = e.indexOf('='); const k = e.slice(0, i), val = e.slice(i + 1);
          if (String(rec[k] ?? '') !== val) fail(`CONFLICT: ${id}.${k} is "${rec[k]}", expected "${val}". Someone else updated it; re-read with get and retry.`, { current: rec });
        }
        const changes = {};
        for (const s of sets) {
          const i = s.indexOf('='); if (i < 1) fail(`Bad --set ${s}`);
          const k = s.slice(0, i), val = s.slice(i + 1);
          guardSet(db, sheet, rec, k, val);
          changes[k] = [rec[k], val]; rec[k] = val;
          if (k === 'status' && sheet === 'Applications') rec.status_date = today();
          if (k === 'company') rec.company_key = companyKey(val);
          if (k === 'url') rec.url_key = urlKey(val);
        }
        if (args.note) rec.notes = [rec.notes, `[${today()} ${agent}] ${args.note}`].filter(Boolean).join(' || ');
        if (sheet === 'Applications' && !sets.some(s => s.startsWith('next_action'))) Object.assign(rec, computeNextAction(rec));
        log(db, { agent, task_id: args.task, action: 'update', entity: sheet, entity_id: id, details: changes });
        if (['Applications', 'Contacts', 'Vacancies', 'Outbox'].includes(sheet) && (Object.keys(changes).length || args.note)) {
          const type = { Applications: 'application', Contacts: 'contact', Vacancies: 'vacancy', Outbox: 'email' }[sheet];
          const st = changes.status ? `status ${changes.status[0] || '(blank)'} -> ${changes.status[1]}` : '';
          history(db, { item_type: type, item_id: id, action: changes.status ? 'status-changed' : 'updated', by: agent, via: args.via || 'tracker', details: [st, Object.entries(changes).filter(([k]) => k !== 'status').map(([k, [, v]]) => `${k}=${String(v).slice(0, 120)}`).join('; '), args.note && `note: ${args.note}`].filter(Boolean).join(' | ') });
        }
        return { ok: true, id, changes, record: rec };
      });
      return out(res);
    }

    case 'create-application': {
      const res = await transact(db => {
        const v = find(db, 'Vacancies', args.vacancy); if (!v) fail(`${args.vacancy} not found`);
        if (v.verification !== 'Verified') fail(`${v.vacancy_id} is not verified as live. Re-verify before preparing an application.`);
        const chk = duplicateCheck(db, v);
        if (chk.verdict === 'BLOCK') fail('Duplicate application blocked', chk);
        const existing = db.Applications.find(a => a.vacancy_id === v.vacancy_id);
        if (existing) return { ok: true, existing: existing.app_id, note: 'Application already exists for this vacancy' };
        const a = { app_id: nextId(db, 'Applications'), vacancy_id: v.vacancy_id, company: v.company, title: v.title, location: v.location, work_mode: v.work_mode, source: v.source, url: v.url, date_confidence: 'missing', cv_version: args.cv || '', cover_letter: args.cover || '', status: 'Draft', status_date: today(), followups_sent: 0, origin: `agent:${agent}`, company_key: v.company_key, url_key: v.url_key, notes: chk.verdict === 'WARN' ? 'DUP-WARN: ' + chk.reasons.join(' | ') : '' };
        Object.assign(a, computeNextAction(a));
        db.Applications.push(a);
        log(db, { agent, task_id: args.task, action: 'create-application', entity: 'Applications', entity_id: a.app_id, details: `${a.company} | ${a.title}` });
        return { ok: true, app_id: a.app_id, dup: chk };
      });
      return out(res);
    }

    case 'request-approval': {
      const id = args.id; const sheet = sheetOf(id);
      const res = await transact(db => {
        const rec = find(db, sheet, id); if (!rec) fail(`${id} not found`);
        if (sheet === 'Outbox' && !['cover-letter', 'application-email'].includes(rec.kind)) { const st = emailState(db, rec); if (st.problems.length) fail(`${id} is not ready for approval: ${st.problems.join('; ')}`); }
        rec.status = 'Awaiting approval'; if (sheet === 'Applications') { rec.status_date = today(); Object.assign(rec, computeNextAction(rec)); }
        log(db, { agent, task_id: args.task, action: 'request-approval', entity: sheet, entity_id: id });
        return { ok: true, id, status: rec.status };
      });
      return out(res);
    }

    case 'approve': case 'reject': {
      const decision = cmd === 'reject' ? 'rejected' : (args.decision || 'approved');
      const res = await transact(db => decide(db, { id: args.id, decision, instruction: args.instruction, via: args.via || actor, reason: args.reason || args.note || '' }));
      return out(res);
    }

    case 'mark-submitted': case 'mark-applied': {
      const res = await transact(db => markSubmitted(db, { id: args.id, date: args.date || today(), channel: args.channel || '', via: args.via || actor, instruction: args.instruction || '' }));
      return out(res);
    }

    case 'record-manual-submission': {
      const res = await transact(db => recordManualSubmission(db, { id: args.id, date: args.date || today(), channel: args.channel || '', via: args.via || actor, instruction: args.instruction || '', evidence: args.evidence || '' }));
      return out(res);
    }

    case 'mark-sent': {
      const res = await transact(db => markSent(db, { id: args.id, date: args.date || today(), via: args.via || actor, instruction: args.instruction || '' }));
      return out(res);
    }

    case 'revise-draft': {
      const res = await transact(db => reviseDraft(db, { id: args.id, reason: args.reason || '', by: args.by || actor, via: args.via || actor, requested_by: args['requested-by'] || '' }));
      return out(res);
    }

    case 'card': {
      const db = await load(); const c = card(db, args.id);
      if (args.json) return out({ ok: true, ...c });
      console.log(c.text); return;
    }

    case 'queue': {
      const db = await load(); const items = queue(db, args.type || 'all');
      return out({ ok: true, count: items.length, items, waiting_for_mohamed: waitingForMohamed(db) });
    }

    case 'dashboard': {
      const res = await transact(db => {
        const d = dashboard(db, args.date || today());
        const dir = process.env.JOBSEARCH_REPORTS_DIR ? process.env.JOBSEARCH_REPORTS_DIR : path.join(ROOT, 'reports');
        fs.mkdirSync(dir, { recursive: true }); const file = path.join(dir, 'dashboard.md'); fs.writeFileSync(file, d.md);
        log(db, { agent, task_id: args.task, action: 'dashboard', details: JSON.stringify(d.counts) });
        return { ...d, file };
      });
      if (args.json) return out({ ok: true, counts: res.counts, file: res.file });
      console.log(res.md); return;
    }

    case 'history': {
      const db = await load(); let rows = db.Review_History;
      if (args.id) { const extra = db.Outbox.filter(d => d.app_id === args.id).map(d => d.draft_id); rows = rows.filter(h => h.item_id === args.id || extra.includes(h.item_id)); }
      if (args.action) rows = rows.filter(h => h.action === args.action);
      rows = rows.slice(-Number(args.limit || 50));
      return out({ ok: true, count: rows.length, rows });
    }

    case 'history-note': {
      // Record a change made outside the tracker (profile, CV proposal, document) in Review_History.
      if (!args.item || !args.action) fail('--item <id or file> and --action are required');
      await transact(db => history(db, { item_type: args.type || 'document', item_id: args.item, action: args.action, by: actor, via: args.via || 'tracker', details: args.details || '' }));
      return out({ ok: true });
    }

    case 'claim-task': {
      const res = await transact(db => claimTask(db, { type: args.type, subject_id: args.subject || '', agent, parent: args.parent || '' }));
      return out(res);
    }

    case 'finish-task': {
      const res = await transact(db => finishTask(db, { id: args.id, status: args.status || 'done', result: args.result || '' }));
      return out(res);
    }

    case 'tasks': {
      const db = await load(); const rows = db.Tasks.filter(t => !args.status || t.status === args.status).slice(-Number(args.limit || 30));
      return out({ ok: true, count: rows.length, rows });
    }

    case 'add-contact': {
      const c = parseJson(args.json, 'contact');
      if (!c.name || !c.company) fail('name and company are required');
      if (!c.info_source) fail('info_source is required (where this contact was found). Never invent contacts.');
      if (c.email_verification && !['verified', 'uncertain'].includes(c.email_verification)) fail('email_verification must be verified | uncertain');
      if (c.contact_purpose && !CONTACT_PURPOSES.includes(c.contact_purpose)) fail(`contact_purpose must be one of: ${CONTACT_PURPOSES.join(' | ')}`);
      if (c.email && !c.contact_purpose) fail('contact_purpose is required for an e-mail address (recruitment | hr-person | generic | privacy | pec | other)');
      const res = await transact(db => {
        const dup = db.Contacts.find(x => (c.linkedin_url && x.linkedin_url === c.linkedin_url) || (x.name?.toLowerCase() === c.name.toLowerCase() && x.company_key === companyKey(c.company)));
        if (dup) return { ok: true, existing: dup.contact_id };
        const rec = {}; for (const k of SHEETS.Contacts.cols) rec[k] = c[k] ?? '';
        rec.contact_id = nextId(db, 'Contacts'); rec.company_key = companyKey(c.company); rec.origin = c.origin || `agent:${agent}`;
        db.Contacts.push(rec);
        log(db, { agent, task_id: args.task, action: 'add-contact', entity: 'Contacts', entity_id: rec.contact_id });
        history(db, { item_type: 'contact', item_id: rec.contact_id, action: 'contact-added', by: agent, via: 'tracker', details: `${rec.name} (${rec.company}) ${rec.email || rec.linkedin_url || ''} | source: ${rec.info_source}` });
        return { ok: true, contact_id: rec.contact_id };
      });
      return out(res);
    }

    case 'log-interaction': {
      const it = parseJson(args.json, 'interaction');
      const res = await transact(db => {
        const rec = {}; for (const k of SHEETS.Interactions.cols) rec[k] = it[k] ?? '';
        rec.interaction_id = nextId(db, 'Interactions'); rec.date = it.date || today(); rec.created_by = agent; rec.origin = it.origin || 'agent';
        db.Interactions.push(rec);
        const a = it.app_id && find(db, 'Applications', it.app_id);
        if (a && rec.direction === 'in') { a.last_contact_date = rec.date; Object.assign(a, computeNextAction(a)); }
        log(db, { agent, task_id: args.task, action: 'log-interaction', entity: 'Interactions', entity_id: rec.interaction_id });
        history(db, { item_type: 'interaction', item_id: rec.app_id || rec.contact_id || rec.interaction_id, action: 'interaction-logged', by: agent, via: 'tracker', details: `${rec.interaction_id} ${rec.date} ${rec.type} ${rec.direction}: ${String(rec.summary).slice(0, 200)}` });
        return { ok: true, interaction_id: rec.interaction_id };
      });
      return out(res);
    }

    case 'research-open': {
      const res = await transact(db => openResearch(db, { app_ids: String(args.app || args.apps || '').split(',').map(x => x.trim()).filter(Boolean), company: args.company || '', by: agent, notes: args.note || '' }));
      return out(res);
    }
    case 'research-lead': {
      const res = await transact(db => addResearchLead(db, { app_id: args.app, address: args.address || '', name: args.name || '', subject: args.subject || '', date: args.date || '', source: args.source || 'e-mail', by: agent }));
      return out(res);
    }
    case 'research-update': {
      const f = { id: args.id, by: agent };
      for (const k of ['status', 'official_site', 'careers_url', 'contact_ids', 'alternatives', 'sources', 'reason', 'draft_ids', 'app_ids', 'notes']) if (args[k.replace(/_/g, '-')] !== undefined) f[k] = args[k.replace(/_/g, '-')];
      const res = await transact(db => updateResearch(db, f));
      return out(res);
    }
    case 'discard': {
      const res = await transact(db => discardItem(db, { id: args.id, reason: args.reason || '', via: args.via || actor, instruction: args.instruction || '' }));
      return out(res);
    }
    case 'email-state': {
      const db = await load(); const d = find(db, 'Outbox', args.id); if (!d) fail(`${args.id} not found`);
      return out({ ok: true, id: d.draft_id, status: d.status, ...emailState(db, d) });
    }

    case 'add-draft': {
      const d = parseJson(args.json, 'draft');
      const res = await transact(db => addDraft(db, d, { agent, task: args.task }));
      return out(res);
    }

    case 'refresh': {
      const res = await transact(db => {
        let n = 0;
        for (const a of db.Applications) {
          if (CLOSED_APP_STATUSES.includes(a.status)) continue;
          const na = computeNextAction(a);
          if (na.next_action !== a.next_action || na.next_action_date !== a.next_action_date) { Object.assign(a, na); n++; }
        }
        log(db, { agent, task_id: args.task, action: 'refresh', details: `${n} next-actions updated` });
        return { ok: true, updated: n };
      });
      return out(res);
    }

    case 'due': {
      const db = await load(); const ref = args.date || today();
      const pend = pendingDraftApps(db);
      const dueAll = db.Applications.filter(a => !CLOSED_APP_STATUSES.includes(a.status) && a.next_action_date && a.next_action_date <= ref);
      const covered = dueAll.filter(a => pend.has(a.app_id) && !['Draft', 'Awaiting approval', 'Approved'].includes(a.status)).map(a => ({ app_id: a.app_id, company: a.company, draft: pend.get(a.app_id) }));
      const due = dueAll.filter(a => !(pend.has(a.app_id) && !['Draft', 'Awaiting approval', 'Approved'].includes(a.status)))
        .map(a => ({ app_id: a.app_id, company: a.company, title: a.title, status: a.status, applied_date: a.applied_date, followups_sent: a.followups_sent, next_action: a.next_action, next_action_date: a.next_action_date, contact_ids: a.contact_ids }));
      const drafts = db.Outbox.filter(d => d.status === 'Awaiting approval').map(d => ({ draft_id: d.draft_id, app_id: d.app_id, subject: d.subject, file: d.file }));
      const approvals = db.Applications.filter(a => a.status === 'Awaiting approval').map(a => ({ app_id: a.app_id, company: a.company, title: a.title }));
      return out({ ok: true, date: ref, due_count: due.length, due, covered_by_pending_draft_count: covered.length, covered_by_pending_draft: covered, drafts_awaiting_approval: drafts, applications_awaiting_approval: approvals });
    }

    case 'shortlist': {
      const min = Number(args.min ?? 60), max = Number(args.max ?? 12);
      const res = await transact(db => {
        const d = today();
        const cands = db.Vacancies.filter(v => ['Verified', 'Shortlisted'].includes(v.status) && v.verification === 'Verified' && v.verified_date && daysBetween(v.verified_date, d) <= 3 && Number(v.fit_score || 0) >= min)
          .filter(v => duplicateCheck(db, v).verdict !== 'BLOCK')
          .sort((a, b) => Number(b.fit_score) - Number(a.fit_score)).slice(0, max);
        db.Shortlist = db.Shortlist.filter(s => s.date !== d);
        cands.forEach((v, i) => {
          if (v.status === 'Verified') { v.status = 'Shortlisted'; v.shortlisted_date = d; }
          db.Shortlist.push({ row: `S-${d}-${String(i + 1).padStart(2, '0')}`, date: d, rank: i + 1, vacancy_id: v.vacancy_id, company: v.company, title: v.title, location: v.location, work_mode: v.work_mode, fit_score: v.fit_score, why: v.fit_reason, url: v.url, verified_date: v.verified_date, user_decision: '' });
        });
        const pend = pendingDraftApps(db);
        const due = db.Applications.filter(a => !CLOSED_APP_STATUSES.includes(a.status) && a.next_action_date && a.next_action_date <= d && !(pend.has(a.app_id) && !['Draft', 'Awaiting approval', 'Approved'].includes(a.status)));
        const drafts = db.Outbox.filter(x => x.status === 'Awaiting approval');
        const md = [`# Daily shortlist: ${d}`, '', `Verified live in the last 3 days, fit score >= ${min}. Reply to the orchestrator with e.g. "approve V-0012" or "skip V-0013".`, '',
          '| # | ID | Company | Role | Location / mode | Fit | Why | Link |', '|---|---|---|---|---|---|---|---|',
          ...cands.map((v, i) => `| ${i + 1} | ${v.vacancy_id} | ${v.company} | ${v.title} | ${v.location || ''} / ${v.work_mode || ''} | ${v.fit_score} | ${String(v.fit_reason || '').replace(/\|/g, '/')} | [posting](${v.url}) |`),
          cands.length ? '' : '_No new verified vacancies above the threshold today._', '',
          `## Drafts awaiting your approval (${drafts.length})`, '', ...drafts.map(x => `- ${x.draft_id}: ${x.subject} → ${x.file}`), '',
          `## Other actions due (${due.length})`, '', ...due.map(a => `- ${a.app_id} ${a.company}: ${a.title} | ${a.status} | **${a.next_action}** (due ${a.next_action_date})`), ''].join('\n');
        const dir = process.env.JOBSEARCH_REPORTS_DIR || path.join(ROOT, 'reports', 'shortlists'); fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `shortlist-${d}.md`); fs.writeFileSync(file, md);
        log(db, { agent, task_id: args.task, action: 'shortlist', details: `${cands.length} vacancies, ${due.length} due actions -> ${file}` });
        return { ok: true, count: cands.length, due: due.length, file };
      });
      return out(res);
    }

    case 'stats': {
      const db = await load(); const A = db.Applications;
      const by = (k) => A.reduce((m, a) => (m[a[k] || '(blank)'] = (m[a[k] || '(blank)'] || 0) + 1, m), {});
      const applied = A.filter(a => a.status !== 'Draft' && a.status !== 'Awaiting approval' && a.status !== 'Approved' && a.status !== 'Closed before applying');
      const responded = applied.filter(a => ['Acknowledged', 'Screening', 'Assessment', 'Interview', 'Offer', 'Accepted', 'Rejected'].includes(a.status));
      const interviews = applied.filter(a => ['Interview', 'Offer', 'Accepted'].includes(a.status) || db.Interactions.some(i => i.app_id === a.app_id && i.type === 'interview'));
      const last7 = applied.filter(a => a.applied_date && daysBetween(a.applied_date, today()) <= 7).length;
      return out({ ok: true, applications_total: A.length, submitted: applied.length, responded: responded.length, response_rate: applied.length ? +(responded.length / applied.length * 100).toFixed(1) : 0, interviews: interviews.length, applied_last_7_days: last7, by_status: by('status'), by_source: by('source'), by_cv_version: by('cv_version'), vacancies: db.Vacancies.length, vacancies_by_status: db.Vacancies.reduce((m, v) => (m[v.status] = (m[v.status] || 0) + 1, m), {}), contacts: db.Contacts.length, drafts_awaiting: db.Outbox.filter(d => d.status === 'Awaiting approval').length });
    }

    case 'audit': {
      const db = await load(); const issues = [];
      const byUrl = {};
      for (const a of db.Applications) if (a.url_key) (byUrl[a.url_key] ||= []).push(a.app_id);
      for (const [k, ids] of Object.entries(byUrl)) if (ids.length > 1) issues.push({ type: 'duplicate-posting', ids, key: k });
      const byCo = {};
      for (const a of db.Applications) if (a.company_key) (byCo[a.company_key] ||= []).push(a);
      for (const [k, list] of Object.entries(byCo)) if (list.length > 1) issues.push({ type: 'multiple-applications-same-company', company: list[0].company, ids: list.map(a => `${a.app_id} "${a.title}" (${a.applied_date || 'no date'})`) });
      for (const a of db.Applications) {
        const miss = ['title', 'url', 'applied_date', 'location'].filter(k => !a[k] && !(k === 'applied_date' && ['Draft', 'Awaiting approval', 'Approved', 'Closed before applying'].includes(a.status)));
        if (miss.length) issues.push({ type: 'missing-fields', id: a.app_id, company: a.company, missing: miss });
        if (!CLOSED_APP_STATUSES.includes(a.status) && !a.next_action) issues.push({ type: 'no-next-action', id: a.app_id });
        if (a.date_confidence === 'ambiguous') issues.push({ type: 'ambiguous-date', id: a.app_id, applied_date: a.applied_date });
      }
      for (const c of db.Contacts) if (!c.related_app_ids) issues.push({ type: 'contact-not-linked', id: c.contact_id, name: c.name, company: c.company });
      const disk = diskStatus(); if (disk.low) issues.push({ type: 'low-disk-space', free_gb: disk.free_gb, warning: disk.warning });
      const summary = issues.reduce((m, i) => (m[i.type] = (m[i.type] || 0) + 1, m), {});
      return out({ ok: true, summary, issues });
    }

    case 'list': {
      const db = await load(); const sheet = args.sheet; if (!SHEETS[sheet]) fail(`Unknown sheet. Use one of ${Object.keys(SHEETS).join(', ')}`);
      let rows = db[sheet];
      if (args.status) rows = rows.filter(r => r.status === args.status);
      if (args.company) rows = rows.filter(r => r.company_key?.includes(companyKey(args.company)));
      if (args.fields) { const f = String(args.fields).split(','); rows = rows.map(r => Object.fromEntries(f.map(k => [k, r[k]]))); }
      if (args.limit) rows = rows.slice(-Number(args.limit));
      return out({ ok: true, count: rows.length, rows });
    }

    case 'get': {
      const db = await load(); const sheet = sheetOf(args.id); const r = sheet && find(db, sheet, args.id);
      if (!r) fail(`${args.id} not found`);
      const related = sheet === 'Applications' ? { interactions: db.Interactions.filter(i => i.app_id === r.app_id), approvals: db.Approvals.filter(p => p.subject_id === r.app_id), drafts: db.Outbox.filter(d => d.app_id === r.app_id) } : {};
      return out({ ok: true, record: r, ...related });
    }

    case 'log': {
      await transact(db => log(db, { agent, task_id: args.task, action: args.action || 'note', details: args.details || '' }));
      return out({ ok: true });
    }

    case 'backup': {
      const b = await withLock(async () => backupNow(args.reason || 'manual'));
      const v = b ? await verifyBackup(b.file) : null;
      return out({ ok: !!(b && b.copy_ok && v?.ok), backup: b, verified: v });
    }
    case 'backups': return out({ ok: true, disk: diskStatus(), backups: listBackups() });
    case 'verify-backups': {
      const names = args.file ? [args.file] : listBackups().map(b => b.file);
      const results = []; for (const n of names) results.push(await verifyBackup(n));
      return out({ ok: results.every(r => r.ok), checked: results.length, failed: results.filter(r => !r.ok), disk: diskStatus(), results: args.file ? results : undefined });
    }

    default: fail(`Unknown command ${cmd}. Run: node tools/tracker.mjs help`);
  }
}
main().catch(e => { out({ ok: false, error: e.message, ...(e.extra || {}) }); process.exitCode = 1; });
