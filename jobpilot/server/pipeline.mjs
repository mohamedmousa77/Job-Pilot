// Where every vacancy is in the workflow, and why it has not progressed. One definition, used by the Command Center
// counters and by Job Discovery, so the numbers and the lists always agree (each vacancy is counted ONCE).
// Freshness is based on the ORIGINAL publication date (posting_date); a later update (updated_date) is shown
// separately and never makes an old posting look new; a rediscovery does not either (discovered_date is ours).
import { today, daysBetween, OPEN_APP_STATUSES, CLOSED_APP_STATUSES } from '../../tools/lib/store.mjs';
import { platformFor } from './portals.mjs';
import { emailState } from '../../tools/lib/review-core.mjs';

export const SUBMITTED = [...OPEN_APP_STATUSES, 'Accepted', 'Rejected', 'Withdrawn', 'No response', 'Closed - project on hold'];
export const PRE_SUBMIT = ['Draft', 'Awaiting approval', 'Approved'];
// The 9 stages Mohamed asked for (+ "below_threshold": evaluated, but under the minimum fit; not proposed).
export const STAGES = ['new', 'awaiting_evaluation', 'suitable', 'awaiting_review', 'ready', 'submitted', 'rejected_by_user', 'unavailable', 'duplicate', 'below_threshold'];

export function freshness(v, ref = today()) {
  const pub = v.posting_date || null;
  if (!pub) {
    const u = v.updated_date || null;
    return { category: 'unknown', age_days: null, published: null, updated: u, updated_days: u ? daysBetween(u, ref) : null, updated_recently: u ? daysBetween(u, ref) <= 7 : false, note: u ? 'Original publication date not shown by the source; only the last update date' : 'Publication date not shown by the source' };
  }
  const age = daysBetween(pub, ref);
  const category = age <= 3 ? 'very_recent' : age <= 7 ? 'recent' : 'older';
  const upd = v.updated_date && v.updated_date !== pub ? v.updated_date : null;
  return { category, age_days: age, published: pub, updated: upd, updated_recently: upd ? daysBetween(upd, ref) <= 7 : false };
}

export const applyMethod = (v) => {
  if (v.apply_method) return v.apply_method;
  const p = platformFor(v.url || '');
  return p.automation === 'supported' ? 'portal-automated' : 'portal-manual';
};

// Stage + plain-language reason for one vacancy.
export function classify(db, v, { minFit = 70, ref = today() } = {}) {
  const app = db.Applications.find(a => a.vacancy_id === v.vacancy_id) || (v.url_key && db.Applications.find(a => a.url_key && a.url_key === v.url_key));
  const fit = v.fit_score === '' || v.fit_score == null ? null : Number(v.fit_score);
  const p = platformFor(v.url || '');
  const manual = p.automation !== 'supported';
  const stale = v.verified_date ? daysBetween(v.verified_date, ref) > 3 : true;
  const sameCompany = db.Applications.filter(a => a !== app && a.company_key && a.company_key === v.company_key && SUBMITTED.includes(a.status));
  const out = (stage, reason, extra = {}) => ({ stage, reason, application: app ? { id: app.app_id, status: app.status, applied_date: app.applied_date || null, channel: app.channel || null } : null, fit, manual, platform: p.name, still_open: v.verification === 'Verified' ? (stale ? 'unknown (last checked ' + v.verified_date + ')' : 'yes (checked ' + v.verified_date + ')') : v.verification === 'Expired' ? 'no' : 'not verified', same_company_applications: sameCompany.map(a => `${a.app_id} (${a.status}${a.applied_date ? ', ' + a.applied_date : ''})`), ...extra });

  if (app && SUBMITTED.includes(app.status)) return out('submitted', `Submitted ${app.applied_date || '(date not recorded)'} as ${app.app_id} (${app.status}).`);
  if (app && ['Declined by Mohamed', 'Closed before applying'].includes(app.status)) return out('rejected_by_user', `${app.app_id}: ${app.status}.`);
  if (app && PRE_SUBMIT.includes(app.status)) {
    if (manual) return out('ready', `${app.app_id} is ready. ${p.name} needs manual submission: open the posting, apply there, then click "Mark as Submitted".`);
    return out('ready', app.status === 'Approved' ? `${app.app_id} is approved; run Execute.` : `${app.app_id} is waiting for your review and Approve & Execute.`);
  }
  if (v.status === 'Applied') return out('submitted', 'Marked Applied in the tracker (no linked application record).');
  if (v.status === 'Approved') return out('ready', 'You chose "Prepare application": the Application Manager prepares it (only what the portal requires).');
  if (v.status === 'Dismissed' || /^rejected/i.test(v.user_decision || '')) return out('rejected_by_user', `You dismissed it${v.user_decision ? ` (${v.user_decision})` : ''}.`);
  if (v.status === 'Expired' || ['Expired', 'Unreachable'].includes(v.verification)) return out('unavailable', `Posting ${v.verification === 'Unreachable' ? 'unreachable' : 'closed / expired'} (checked ${v.verified_date || '?'}).`);
  if (v.status === 'Unverified (legacy)') return out('duplicate', 'Historical record imported from the old workbooks.');
  const dupVac = db.Vacancies.find(x => x !== v && x.url_key && x.url_key === v.url_key);
  if (dupVac) return out('duplicate', `Same posting as ${dupVac.vacancy_id}.`);
  if (v.verification !== 'Verified') return out(daysBetween(v.discovered_date || ref, ref) <= 1 ? 'new' : 'awaiting_evaluation', `Not verified as live yet${v.notes ? `: ${String(v.notes).slice(0, 160)}` : ''}.`);
  if (fit == null) return out('awaiting_evaluation', 'Verified, but not scored yet.');
  if (fit < minFit) return out('below_threshold', `Fit ${fit} is below your minimum (${minFit}): not proposed for an application.`);
  if (v.status === 'Shortlisted') return out('awaiting_review', `Shortlisted (fit ${fit}). Waiting for your decision: Prepare application, Mark as Submitted, or Dismiss.`);
  return out('suitable', `Suitable (fit ${fit}). Waiting for your decision: Prepare application, Mark as Submitted, or Dismiss.`);
}

// Counts for the Command Center: every number is a list of ids the user can open.
export function funnel(db, { minFit = 70, ref = today() } = {}) {
  const ids = (arr) => arr.map(x => x.research_id || x.draft_id || x.app_id || x.vacancy_id);
  const rows = db.Vacancies.map(v => ({ v, c: classify(db, v, { minFit, ref }) }));
  const recent = rows.filter(r => r.v.discovered_date === ref);
  const by = (st) => rows.filter(r => st.includes(r.c.stage)).map(r => r.v);
  const preApps = db.Applications.filter(a => PRE_SUBMIT.includes(a.status));
  const manualReady = preApps.filter(a => platformFor(a.url || '').automation !== 'supported');
  const awaitingApproval = preApps.filter(a => a.status === 'Awaiting approval' && platformFor(a.url || '').automation === 'supported');
  const submitted = db.Applications.filter(a => SUBMITTED.includes(a.status));
  // 2026-12-11: an application sent by e-mail is shown and counted in E-mails (not twice: see apps_ready)
  const isEmail = (d) => d.kind !== 'cover-letter';
  const emailApps = new Set(db.Outbox.filter(d => d.kind === 'application-email' && ['Draft', 'Awaiting approval', 'Approved', 'Research required'].includes(d.status)).map(d => d.app_id));
  // Only complete e-mails with a verified recruitment recipient are "awaiting approval" (Mohamed, 2026-12-06).
  const fuAwaiting = db.Outbox.filter(d => isEmail(d) && d.status === 'Awaiting approval' && emailState(db, d).ready);
  const research = (db.Contact_Research || []).filter(r => ['Research required', 'Research in progress'].includes(r.status));
  const sent = db.Outbox.filter(d => isEmail(d) && d.status === 'Sent by user');
  // Command Center (Mohamed, 2026-12-09): closed postings never count as vacancies; action figures only.
  const CLOSED_STAGES = ['submitted', 'rejected_by_user', 'unavailable', 'duplicate'];
  const withApp = new Set(db.Applications.map(a => a.vacancy_id).filter(Boolean));
  const isClosed = (r) => r.v.verification === 'Expired' || r.c.stage === 'duplicate';   // Unreachable = not confirmed open, not closed
  // 2026-12-09 (Mohamed: "when I'm done with one vacancy it should be removed from the list"): vacancies already handled
  // (submitted / in Applications / dismissed) are not counted here and not listed in these views.
  const handled = (r) => !!r.c.application || ['submitted', 'rejected_by_user'].includes(r.c.stage);
  const todo = recent.filter(r => !handled(r));
  const openToday = todo.filter(r => !isClosed(r) && r.v.verification === 'Verified');
  const unconfirmedToday = todo.filter(r => !isClosed(r) && r.v.verification !== 'Verified');
  const closedToday = todo.filter(isClosed);
  // Same rule as the Job Discovery "To decide" tab: no application, not closed, not low fit (< 50).
  const toDecide = rows.filter(r => !withApp.has(r.v.vacancy_id) && !CLOSED_STAGES.includes(r.c.stage) && !(r.v.fit_score !== '' && r.v.fit_score != null && Number(r.v.fit_score) < 50));
  const approvedUnsent = db.Outbox.filter(d => isEmail(d) && d.status === 'Approved');
  return {
    open_today: ids(openToday.map(r => r.v)),
    unconfirmed_today: ids(unconfirmedToday.map(r => r.v)),
    closed_today: ids(closedToday.map(r => r.v)),
    others_today: ids([...unconfirmedToday, ...closedToday].map(r => r.v)),
    to_decide: ids(toDecide.map(r => r.v)),
    apps_ready: ids(preApps.filter(a => !emailApps.has(a.app_id))),
    emails_approved_unsent: ids(approvedUnsent),
    discovered_today: ids(recent.map(r => r.v)),
    evaluated_today: ids(recent.filter(r => r.c.fit != null).map(r => r.v)),
    suitable: ids(by(['suitable', 'awaiting_review'])),
    ready_manual: ids(manualReady),
    awaiting_approval: ids(awaitingApproval),
    submitted: ids(submitted),
    submitted_manual: ids(submitted.filter(a => /^Manual/i.test(a.channel || ''))),
    submitted_automated: ids(submitted.filter(a => /^Automated/i.test(a.channel || ''))),
    followups_awaiting: ids(fuAwaiting),
    contact_research: ids(research),
    emails_sent: ids(sent),
    by_stage: Object.fromEntries(STAGES.map(s => [s, rows.filter(r => r.c.stage === s).length])),
  };
}
