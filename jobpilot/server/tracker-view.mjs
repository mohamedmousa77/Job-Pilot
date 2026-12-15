// Read-only views of the shared tracker, built with the EXISTING tracker code (tools/lib/store.mjs and
// tools/lib/review-core.mjs). Writes are in actions.mjs.
import fs from 'node:fs';
import { load, TRACKER, STATUS, SHEETS, today, daysBetween, listBackups, diskStatus } from '../../tools/lib/store.mjs';
import { dashboard, approvalStatus } from '../../tools/lib/review-core.mjs';
import { mapApplication, mapVacancy, SUBMITTED_STATUSES, COLUMNS } from './kanban.mjs';
import { funnel, classify, freshness } from './pipeline.mjs';

let cache = { key: '', db: null };
export async function trackerDb() {
  const st = fs.statSync(TRACKER);
  const key = `${st.mtimeMs}:${st.size}`;
  if (cache.key !== key) cache = { key, db: await load(TRACKER) };
  return cache.db;
}
export const trackerInfo = () => { const st = fs.statSync(TRACKER); return { path: TRACKER, modified: st.mtime.toISOString(), size: st.size }; };

const salaryStatus = (s) => {
  if (!s) return 'not_disclosed';
  if (/negoziabil|negotiable|da concordare|da definire|commisurat/i.test(s)) return 'negotiable';
  return 'disclosed';  // "below expected range" needs Mohamed's confirmed RAL (answer bank, later phase): never guessed
};
const vacancyOut = (v) => ({
  id: v.vacancy_id, company: v.company, title: v.title, location: v.location || null, work_mode: v.work_mode || null,
  contract: v.contract || null, salary: v.salary || null, salary_status: salaryStatus(v.salary), fit_score: v.fit_score === '' ? null : Number(v.fit_score),
  fit_reason: v.fit_reason || null, gaps: v.gaps || null, source: v.source || null, url: v.url || null, status: v.status,
  verification: v.verification || null, verified_date: v.verified_date || null, discovered_date: v.discovered_date || null,
});

export async function overview({ minFit = 70 } = {}) {
  const db = await trackerDb();
  const ref = today();
  const d = dashboard(db, ref).counts;
  const isToday = (ts) => String(ts || '').startsWith(ref);
  const approvedInvalid = db.Applications.filter(a => a.status === 'Approved').map(a => ({ id: a.app_id, ...safe(() => approvalStatus(db, a.app_id)) })).filter(x => x.valid === false);
  // 2026-12-11: a failed run that a later run of the same task completed (e.g. retried after a network outage) is no longer a problem
  const redone = (t) => db.Tasks.some(x => x !== t && x.type === t.type && x.status === 'done' && String(x.claimed_at) > String(t.claimed_at));
  const failedTasks = db.Tasks.filter(t => t.status === 'failed' && daysBetween(String(t.finished_at || t.claimed_at).slice(0, 10), ref) <= 7 && !redone(t));
  const staleClaims = db.Tasks.filter(t => t.status === 'claimed' && (Date.now() - new Date(String(t.claimed_at).replace(' ', 'T')).getTime()) > 6 * 3600000);
  const disk = diskStatus();
  const activity = [
    ...db.Activity_Log.filter(l => isToday(l.timestamp)).map(l => ({ at: l.timestamp, kind: 'activity', who: l.agent, action: l.action, item: l.entity_id, details: l.details })),
    ...db.Review_History.filter(h => isToday(h.timestamp)).map(h => ({ at: h.timestamp, kind: 'review', who: h.by, action: h.action, item: h.item_id, details: h.details })),
  ].sort((a, b) => (a.at < b.at ? 1 : -1));
  // Suitable, open, undecided vacancies (fit >= minimum): freshest first, then fit. Each counted once.
  const fresh = { very_recent: 0, recent: 1, unknown: 2, older: 3 };
  const rank = (f) => (f.category === 'unknown' && f.updated_recently ? 1.5 : fresh[f.category]);
  const opportunities = db.Vacancies.map(v => ({ v, c: classify(db, v, { minFit, ref }), f: freshness(v, ref) }))
    .filter(x => ['suitable', 'awaiting_review'].includes(x.c.stage))
    .sort((a, b) => rank(a.f) - rank(b.f) || Number(b.v.fit_score || 0) - Number(a.v.fit_score || 0))
    .map(x => ({ ...vacancyOut(x.v), posting_date: x.v.posting_date || null, updated_date: x.v.updated_date || null, freshness: x.f, stage: x.c.stage, reason: x.c.reason, manual: x.c.manual }));
  const fn = funnel(db, { minFit, ref });
  return {
    date: ref,
    // Separate figures, never added together: each one is the length of an id list (funnel) the user can open.
    metrics: {
      apps_ready: fn.apps_ready.length,
      emails_ready: fn.followups_awaiting.length,
      emails_to_send: fn.emails_approved_unsent.length,
      to_decide: fn.to_decide.length,
      open_today: fn.open_today.length,
      unconfirmed_today: fn.unconfirmed_today.length,
      closed_today: fn.closed_today.length,
      vacancies_discovered: fn.discovered_today.length,
      vacancies_evaluated: fn.evaluated_today.length,
      suitable_vacancies: fn.suitable.length,
      ready_manual: fn.ready_manual.length,
      applications_awaiting_approval: fn.awaiting_approval.length,
      submitted_applications: fn.submitted.length,
      followups_awaiting_approval: fn.followups_awaiting.length,
      contact_research_required: fn.contact_research.length,
      emails_sent: fn.emails_sent.length,
      interviews_in_progress: db.Applications.filter(a => a.status === 'Interview').length,
      followups_due: d.due,
      recent_replies: d.recent_responses,
      attention: failedTasks.length + staleClaims.length + approvedInvalid.length + (disk.low ? 1 : 0),
    },
    attention: [
      ...failedTasks.map(t => ({ type: 'task_failed', id: t.task_id, text: `${t.type} ${t.subject_id}: ${t.result || 'failed'}` })),
      ...staleClaims.map(t => ({ type: 'task_stale', id: t.task_id, text: `${t.agent} claimed ${t.type} ${t.subject_id} at ${t.claimed_at}` })),
      ...approvedInvalid.map(x => ({ type: 'approval_invalid', id: x.id, text: x.reason })),
      ...(disk.low ? [{ type: 'low_disk', id: 'disk', text: disk.warning }] : []),
    ],
    today: {
      jobs_discovered: db.Vacancies.filter(v => v.discovered_date === ref).length,
      jobs_evaluated: db.Activity_Log.filter(l => isToday(l.timestamp) && /score|rescore|fit/i.test(`${l.action} ${l.details}`)).length,
      documents_prepared: db.Outbox.filter(o => o.created === ref).length,
      approvals: db.Review_History.filter(h => isToday(h.timestamp) && h.action === 'approved').length,
      submitted: db.Review_History.filter(h => isToday(h.timestamp) && h.action === 'submitted').length,
      emails_sent: db.Review_History.filter(h => isToday(h.timestamp) && h.action === 'sent').length,
      emails_received: db.Interactions.filter(i => i.date === ref && i.direction === 'in').length,
      events: activity.slice(0, 50),
    },
    funnel: fn, min_fit: minFit,
    opportunities: opportunities.slice(0, 20),
    unavailable: [],
  };
}
const safe = (fn) => { try { return fn(); } catch (e) { return { valid: false, reason: e.message }; } };

export async function applications() {
  const db = await trackerDb();
  const vac = new Map(db.Vacancies.map(v => [v.vacancy_id, v]));
  // Mohamed, 2026-12-15: an application that is only an e-mail not yet sent lives on the E-mails page alone (no duplicate)
  const PRE = ['Discovered', 'Draft', 'Awaiting approval', 'Approved'];
  const mailApps = new Set(db.Outbox.filter(d => d.kind === 'application-email' && ['Draft', 'Awaiting approval', 'Approved', 'Research required'].includes(d.status)).flatMap(d => String(d.app_id || '').split(',').map(s => s.trim())));
  return db.Applications.map(a => {
    const v = vac.get(a.vacancy_id) || {};
    const m = mapApplication(a.status);
    return {
      id: a.app_id, vacancy_id: a.vacancy_id || null, company: a.company, title: a.title, location: a.location || v.location || null,
      work_mode: a.work_mode || v.work_mode || null, source: a.source || null, url: a.url || v.url || null, applied_date: a.applied_date || null,
      date_confidence: a.date_confidence || null, status: a.status, status_date: a.status_date || null, column: m.column, badge: m.badge,
      cv_version: a.cv_version || null, fit_score: v.fit_score === undefined || v.fit_score === '' ? null : Number(v.fit_score),
      contract: v.contract || null, salary_status: salaryStatus(v.salary), next_action: a.next_action || null, next_action_date: a.next_action_date || null,
      followups_sent: Number(a.followups_sent || 0), origin: a.origin || null, notes: a.notes || null,
      email_pending: mailApps.has(a.app_id) && PRE.includes(a.status),
    };
  });
}

// Proves the dashboard shows every tracker record (spec §21: validate counts, ids, statuses, important fields).
export async function validation() {
  const db = await trackerDb();
  const apps = await applications();
  const checks = [];
  const add = (name, ok, detail = '') => checks.push({ name, ok, detail });
  const counts = Object.fromEntries(Object.keys(SHEETS).map(s => [s, db[s].length]));
  add('every application in the tracker is listed by JobPilot', apps.length === db.Applications.length, `${apps.length} of ${db.Applications.length}`);
  const ids = apps.map(a => a.id);
  add('application ids are unique and unchanged', new Set(ids).size === ids.length && ids.every((id, i) => id === db.Applications[i].app_id), `${new Set(ids).size} unique`);
  const badApp = db.Applications.filter(a => !STATUS.application.includes(a.status));
  add('every application status is a known tracker status', !badApp.length, badApp.map(a => `${a.app_id}:${a.status}`).join(', '));
  const unmapped = apps.filter(a => a.column === 'unmapped');
  add('every application has a Kanban column (display mapping)', !unmapped.length, unmapped.map(a => `${a.id}:${a.status}`).join(', '));
  add('"No response" is never shown as rejected', apps.filter(a => a.status === 'No response').every(a => a.column === 'submitted'), '');
  const unmappedVac = db.Vacancies.filter(v => mapVacancy(v.status)?.column === 'unmapped');
  add('every vacancy status is mapped', !unmappedVac.length, unmappedVac.map(v => `${v.vacancy_id}:${v.status}`).join(', '));
  const vacIds = new Set(db.Vacancies.map(v => v.vacancy_id));
  const orphan = db.Applications.filter(a => a.vacancy_id && !vacIds.has(a.vacancy_id));
  add('application → vacancy references resolve', !orphan.length, orphan.map(a => `${a.app_id}→${a.vacancy_id}`).join(', '));
  const fieldsSame = apps.every((a, i) => { const t = db.Applications[i]; return a.company === t.company && a.title === t.title && a.status === t.status && (a.applied_date || '') === (t.applied_date || ''); });
  add('company, title, status and applied date match the tracker exactly', fieldsSame);
  const noDate = db.Applications.filter(a => !a.applied_date && SUBMITTED_STATUSES.includes(a.status));
  checks.push({ name: 'submitted applications without an applied date (shown as "date unknown", not invented)', ok: true, info: true, detail: `${noDate.length}: ${noDate.map(a => a.app_id).join(', ')}` });
  return { ok: checks.every(c => c.ok), generated: new Date().toISOString(), tracker: trackerInfo(), counts, columns: COLUMNS, checks };
}

export function backupsInfo() {
  return { disk: diskStatus(), tracker_backups: listBackups() };
}
