// Prints the vacancies waiting to be prepared as applications, as JSON. Read-only. Exit code 0 always.
// Used by scheduler/run-task.ps1 (prepare-applications) to skip the AI run when there is nothing to prepare.
//   approved: Mohamed clicked "Prepare application" in JobPilot (status Approved), no application yet.
//   auto:     Mohamed's rule (2026-12-08): a vacancy verified as live with fit_score >= AUTO_MIN_FIT is prepared
//             directly, without waiting for his click. Not auto: anything he dismissed or decided on, a posting
//             already applied to (BLOCK), or a similar role at the same company (WARN "similar role"): those stay
//             in Job Discovery for his decision.
// Output: {"count": n, "ids": [...], "approved": [...], "auto": [...], "auto_min_fit": 70}
import { load, duplicateCheck } from './lib/store.mjs';

const AUTO_MIN_FIT = 70;
const db = await load();
const withApp = new Set(db.Applications.map(a => a.vacancy_id).filter(Boolean));
const approved = db.Vacancies.filter(v => v.status === 'Approved' && !withApp.has(v.vacancy_id)).map(v => v.vacancy_id);
const auto = db.Vacancies.filter(v => {
  if (withApp.has(v.vacancy_id) || approved.includes(v.vacancy_id)) return false;
  if (!['Verified', 'Shortlisted'].includes(v.status) || v.verification !== 'Verified') return false;
  if (String(v.user_decision || '').trim()) return false;
  const fit = Number(v.fit_score); if (!Number.isFinite(fit) || fit < AUTO_MIN_FIT) return false;
  const chk = duplicateCheck(db, v);
  if (chk.verdict === 'BLOCK' || chk.reasons.some(r => /similar role already applied/i.test(r))) return false;
  return true;
}).map(v => v.vacancy_id);
const ids = [...approved, ...auto];
console.log(JSON.stringify({ count: ids.length, ids, approved, auto, auto_min_fit: AUTO_MIN_FIT }));
