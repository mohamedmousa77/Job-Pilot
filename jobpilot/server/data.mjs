// Read models: Job Discovery, application detail + documents/versions/diff, statistics, interviews.
// All numbers come from the tracker, the package files and JobPilot's own tables. Missing data is reported as
// missing (null + a note), never as zero and never estimated.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, resolvePath, relPath, readDraft, duplicateCheck, daysBetween, today, titleSimilarity } from '../../tools/lib/store.mjs';
import * as core from '../../tools/lib/review-core.mjs';
import { mapApplication, mapVacancy, SUBMITTED_STATUSES } from './kanban.mjs';
import { packageDir, packagePlaceholders } from './actions.mjs';
import { platformFor, parseAnswers } from './portals.mjs';
import { classify, freshness, applyMethod, funnel } from './pipeline.mjs';

const num = (v) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
const reportsDir = () => path.join(ROOT, 'reports', 'discovery');

// ------------------------------------------------------------------ discovery
export function discoveryReports() {
  const dir = reportsDir(); if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => /^\d{4}-\d{2}-\d{2}-\d\.json$/.test(f)).sort().reverse().map(f => {
    try { return { file: f, ...JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) }; } catch (e) { return { file: f, error: `unreadable report: ${e.message}` }; }
  });
}
export function discovery(db, { minFit = 70 } = {}) {
  const reports = discoveryReports();
  const byVac = new Map();
  for (const r of [...reports].reverse()) for (const v of r.vacancies || []) if (v.vacancy_id) byVac.set(v.vacancy_id, { ...(byVac.get(v.vacancy_id) || {}), ...v, report: r.file });
  const appsByVac = new Map(db.Applications.filter(a => a.vacancy_id).map(a => [a.vacancy_id, a]));
  const vacancies = db.Vacancies.map(v => {
    const extra = byVac.get(v.vacancy_id) || null;
    const dup = duplicateCheck(db, { company: v.company, title: v.title, url: v.url });
    const others = db.Vacancies.filter(x => x.vacancy_id !== v.vacancy_id && x.company_key && x.company_key === v.company_key && titleSimilarity(x.title, v.title) >= 0.6);
    const app = appsByVac.get(v.vacancy_id);
    const p = platformFor(v.url || '');
    return {
      id: v.vacancy_id, company: v.company, title: v.title, location: v.location || null, work_mode: v.work_mode || null, contract: v.contract || null,
      salary: v.salary || null, source: v.source || null, url: v.url || null, discovered_date: v.discovered_date || null, posting_date: v.posting_date || null,
      verified_date: v.verified_date || null, verification: v.verification || null, status: v.status, user_decision: v.user_decision || null,
      fit_score: num(v.fit_score), fit_reason: v.fit_reason || null, gaps: v.gaps || null, seniority: v.seniority || null, language: v.language || null,
      board: mapVacancy(v.status), application: app ? { id: app.app_id, status: app.status } : null,
      score_breakdown: extra?.score_breakdown || null, strengths: extra?.strengths || null, missing_requirements: extra?.missing_requirements || null,
      apply_method: extra?.apply_method || applyMethod(v), updated_date: v.updated_date || null,
      freshness: freshness(v), progress: classify(db, v, { minFit }), also_seen: extra?.also_seen || [], report: extra?.report || null,
      automation: { platform: p.name, automation: p.automation, reason: p.reason },
      duplicates: others.map(o => ({ id: o.vacancy_id, title: o.title, url: o.url, source: o.source, status: o.status })),
      duplicate_check: dup.verdict === 'OK' ? null : { verdict: dup.verdict, reasons: dup.reasons.filter(r => !/already in Vacancies as/.test(r) || !r.includes(v.vacancy_id)) },
      stale: v.verified_date ? daysBetween(v.verified_date, today()) > 3 : null,
    };
  }).sort((a, b) => String(b.discovered_date || '').localeCompare(String(a.discovered_date || '')) || (b.fit_score ?? -1) - (a.fit_score ?? -1));
  const sources = reports.flatMap(r => (r.sources || []).map(s => ({ ...s, run: r.file })));
  return {
    vacancies, min_fit: minFit, funnel: funnel(db, { minFit }), reports: reports.map(r => ({ file: r.file, run: r.run || null, error: r.error || null, sources: (r.sources || []).length, vacancies: (r.vacancies || []).length })), sources,
    note: reports.length ? null : 'No source reports yet: runs before the JobPilot prompt addition (2026-12-06) did not record per-source results. Score breakdowns appear for vacancies found after that.',
  };
}

// ------------------------------------------------------------------ application detail
const verDir = () => process.env.JOBSEARCH_VERSIONS_DIR || path.join(ROOT, 'outbox', '.versions');
function versionsOf(prefix) {
  const d = verDir(); if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter(f => f.startsWith(prefix + '.v')).map(f => ({ file: relPath(path.join(d, f)), version: Number((f.match(/\.v(\d+)\./) || [])[1]) })).sort((a, b) => a.version - b.version);
}
export function documents(db, appId) {
  const a = core.find(db, 'Applications', appId); if (!a) return null;
  const dir = packageDir(db, appId);
  const docs = [];
  for (const d of db.Outbox.filter(x => String(x.app_id || '').split(',').map(s => s.trim()).includes(appId))) {
    const exists = fs.existsSync(resolvePath(d.file));
    const r = exists ? readDraft(d.file) : null;
    docs.push({ id: d.draft_id, kind: d.kind, role: ['cover-letter', 'application-email'].includes(d.kind) ? 'package' : 'message', file: d.file, status: d.status, version: Number(d.version || 1), to: r?.meta.to || d.to || null, subject: r?.meta.subject || d.subject || null, channel: r?.meta.channel || d.channel || null, hash: r?.hash || null, approved_hash: d.approved_hash || null, changed_after_approval: d.status === 'Approved' && r && r.hash !== d.approved_hash, exists, editable: ['Draft', 'Awaiting approval', 'Approved'].includes(d.status), versions: versionsOf(d.draft_id) });
  }
  if (dir) for (const n of ['cv-tailoring.md', 'answers.md', 'submission.md']) {
    const f = path.join(dir, n);
    docs.push({ id: `${appId}:${n}`, kind: n.replace('.md', ''), role: 'package', file: relPath(f), exists: fs.existsSync(f), editable: !SUBMITTED_STATUSES.includes(a.status), versions: versionsOf(`${appId}.${n.replace('.md', '')}`) });
  }
  const cv = core.packageContents(db, appId).parts.find(p => p.role.startsWith('cv '));
  return { docs, cv: cv ? { version: a.cv_version, file: cv.file } : { version: a.cv_version || null, file: null, missing: true }, dir: dir ? relPath(dir) : null };
}
export function readFileSafe(rel) {
  const abs = path.resolve(resolvePath(rel));
  const okRoots = [path.join(ROOT, 'outbox'), path.join(ROOT, 'profile', 'cv', 'approved'), path.join(ROOT, 'profile', 'originals'), path.join(ROOT, 'reports')].map(p => path.resolve(p) + path.sep);
  if (!okRoots.some(r => abs.startsWith(r))) throw Object.assign(new Error('File outside the allowed folders'), { status: 403 });
  if (!fs.existsSync(abs)) throw Object.assign(new Error('not found'), { status: 404 });
  return abs;
}
// Line diff (LCS) between two text files, for comparing document versions.
export function diff(aText, bText) {
  const a = aText.replace(/\r\n/g, '\n').split('\n'), b = bText.replace(/\r\n/g, '\n').split('\n');
  if (a.length * b.length > 4e6) return [{ op: 'note', text: 'Files too large to compare line by line.' }];
  const L = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (i < a.length && j < b.length) { if (a[i] === b[j]) { out.push({ op: '=', text: a[i] }); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) out.push({ op: '-', text: a[i++] }); else out.push({ op: '+', text: b[j++] }); }
  while (i < a.length) out.push({ op: '-', text: a[i++] }); while (j < b.length) out.push({ op: '+', text: b[j++] });
  return out;
}

export function applicationDetail(db, appId, { sqlite }) {
  const a = core.find(db, 'Applications', appId); if (!a) return null;
  const v = core.find(db, 'Vacancies', a.vacancy_id) || {};
  const contents = core.packageContents(db, appId);
  const st = a.status === 'Approved' ? core.approvalStatus(db, appId) : null;
  const approvals = db.Approvals.filter(p => p.subject_id === appId || db.Outbox.some(d => d.draft_id === p.subject_id && d.app_id === appId));
  const hist = db.Review_History.filter(h => h.item_id === appId || db.Outbox.some(d => d.draft_id === h.item_id && String(d.app_id || '').includes(appId)));
  const logs = db.Activity_Log.filter(l => l.entity_id === appId).slice(-50);
  const card = core.card(db, appId);
  const placeholders = ['Draft', 'Awaiting approval', 'Approved'].includes(a.status) ? packagePlaceholders(db, appId) : [];
  const answersPart = contents.parts.find(p => p.role === 'answers');
  return {
    app: { ...a, board: mapApplication(a.status) },
    vacancy: v.vacancy_id ? { id: v.vacancy_id, fit_score: num(v.fit_score), fit_reason: v.fit_reason || null, gaps: v.gaps || null, salary: v.salary || null, contract: v.contract || null, verified_date: v.verified_date || null, source: v.source || null, url: v.url || null, status: v.status } : null,
    package: { hash: contents.hash, parts: contents.parts, missing: contents.missing, placeholders, approval: st, can_approve: ['Draft', 'Awaiting approval', 'Approved'].includes(a.status) && !contents.missing.length && !placeholders.length && !(st && st.valid) },
    answers: answersPart ? parseAnswers(answersPart.file) : null,
    card_text: card.text,
    approvals, history: hist, activity: logs,
    interactions: db.Interactions.filter(i => String(i.app_id || '').split(',').map(s => s.trim()).includes(appId)),
    contacts: db.Contacts.filter(c => String(c.related_app_ids || '').includes(appId)),
    same_company: db.Applications.filter(x => x.app_id !== appId && x.company_key && x.company_key === a.company_key).map(x => ({ id: x.app_id, title: x.title, status: x.status, applied_date: x.applied_date || null })),
    executions: sqlite.prepare('SELECT * FROM executions WHERE item_id = ? ORDER BY id DESC').all(appId).map(r => ({ ...r, evidence: r.evidence ? JSON.parse(r.evidence) : null })),
    mail: sqlite.prepare('SELECT * FROM mail_index WHERE app_id = ? ORDER BY received DESC').all(appId),
    interviews: sqlite.prepare('SELECT * FROM interviews WHERE app_id = ? ORDER BY starts_at').all(appId),
  };
}

// ------------------------------------------------------------------ statistics
export function statistics(db, { from = null, to = null, sqlite } = {}) {
  const inRange = (d) => d && (!from || d >= from) && (!to || d <= to);
  const submitted = db.Applications.filter(a => SUBMITTED_STATUSES.includes(a.status));
  const dated = submitted.filter(a => a.applied_date);
  const undated = submitted.filter(a => !a.applied_date);
  const scope = (from || to) ? dated.filter(a => inRange(a.applied_date)) : submitted;
  const ivApps = new Set(sqlite.prepare('SELECT DISTINCT app_id FROM interviews').all().map(r => r.app_id));
  for (const h of db.Review_History) if (h.action === 'status-changed' && /→ (Interview|Offer|Accepted)/.test(h.details || '')) ivApps.add(h.item_id);
  const reachedInterview = (a) => ['Interview', 'Offer', 'Accepted'].includes(a.status) || ivApps.has(a.app_id);
  const responded = (a) => !['Applied', 'No response'].includes(a.status) || db.Interactions.some(i => i.app_id === a.app_id && i.direction === 'in');
  const positive = (a) => ['Screening', 'Assessment', 'Interview', 'Offer', 'Accepted'].includes(a.status) || reachedInterview(a);
  const rate = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);
  const months = {};
  for (const a of dated) { if (!inRange(a.applied_date) && (from || to)) continue; const m = a.applied_date.slice(0, 7); months[m] = (months[m] || 0) + 1; }
  const group = (key) => {
    const g = {};
    for (const a of scope) { const k = a[key] || '(not recorded)'; const x = g[k] || (g[k] = { key: k, submitted: 0, responses: 0, positive: 0, interviews: 0, rejections: 0 }); x.submitted++; if (responded(a)) x.responses++; if (positive(a)) x.positive++; if (reachedInterview(a)) x.interviews++; if (a.status === 'Rejected') x.rejections++; }
    return Object.values(g).map(x => ({ ...x, response_rate: rate(x.responses, x.submitted), positive_rate: rate(x.positive, x.submitted) })).sort((p, q) => q.submitted - p.submitted);
  };
  const times = [];
  for (const a of scope) {
    if (!a.applied_date) continue;
    const firstIn = db.Interactions.filter(i => i.app_id === a.app_id && i.direction === 'in' && i.date && i.date >= a.applied_date).map(i => i.date).sort()[0];
    if (firstIn) times.push(daysBetween(a.applied_date, firstIn));
  }
  return {
    filter: { from, to },
    totals: {
      submitted: scope.length,
      interviews: scope.filter(reachedInterview).length,
      offers: scope.filter(a => ['Offer', 'Accepted'].includes(a.status)).length,
      rejections: scope.filter(a => a.status === 'Rejected').length,
      no_response: scope.filter(a => a.status === 'No response').length,
      awaiting_reply: scope.filter(a => a.status === 'Applied').length,
      declined_by_you: db.Applications.filter(a => a.status === 'Declined by Mohamed').length,
    },
    rates: {
      response_rate: rate(scope.filter(responded).length, scope.length),
      success_rate: rate(scope.filter(positive).length, scope.length),
      rejection_rate: rate(scope.filter(a => a.status === 'Rejected').length, scope.length),
      definitions: { response_rate: 'any employer reply or status after Applied / submitted', success_rate: 'reached screening, assessment, interview or offer / submitted', rejection_rate: 'rejected by the employer / submitted ("No response" is not a rejection)' },
    },
    by_month: Object.entries(months).sort().map(([month, n]) => ({ month, submitted: n })),
    by_source: group('source'), by_cv: group('cv_version'),
    response_time: { average_days: times.length ? Math.round((times.reduce((s, x) => s + x, 0) / times.length) * 10) / 10 : null, measured: times.length, note: times.length ? null : 'No dated employer replies recorded yet: average response time cannot be computed.' },
    missing: {
      submitted_without_date: undated.length, excluded_from_date_filters: (from || to) ? undated.length : 0,
      without_cv_version: scope.filter(a => !a.cv_version).length, without_source: scope.filter(a => !a.source).length,
      note: 'Applications without a date are counted in totals but cannot appear in the monthly chart or in date-filtered views.',
    },
  };
}

// ------------------------------------------------------------------ interviews
const IV_TYPES = ['phone', 'video', 'in-person'];
const IV_STATUS = ['scheduled', 'completed', 'cancelled', 'rescheduled'];
// "2026-12-10T15:00" in Europe/Rome -> ISO UTC (handles CET/CEST)
export function romeToUtc(local, tz = 'Europe/Rome') {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) throw Object.assign(new Error('Date/time must be YYYY-MM-DDTHH:MM'), { status: 400 });
  const guess = Date.parse(local + ':00Z');
  const parts = (t) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(t)).filter(p => p.type !== 'literal').map(p => [p.type, p.value]));
  let t = guess;
  for (let k = 0; k < 2; k++) { const p = parts(t); const shown = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`); t += guess - shown; }
  return new Date(t).toISOString();
}
export function saveInterview(sqlite, db, body, id = null) {
  if (!core.find(db, 'Applications', body.app_id)) throw Object.assign(new Error('Unknown application'), { status: 400 });
  if (!IV_TYPES.includes(body.type)) throw Object.assign(new Error('type must be phone, video or in-person'), { status: 400 });
  const status = body.status || 'scheduled'; if (!IV_STATUS.includes(status)) throw Object.assign(new Error('bad status'), { status: 400 });
  const tz = body.tz || 'Europe/Rome';
  const starts = romeToUtc(String(body.local_time || ''), tz);
  const round = Math.max(1, Math.min(20, Number(body.round) || 1));
  const s = (x, n = 500) => (x ? String(x).slice(0, n) : null);
  const now = Date.now();
  if (id) {
    const old = sqlite.prepare('SELECT * FROM interviews WHERE id = ?').get(id); if (!old) throw Object.assign(new Error('not found'), { status: 404 });
    const moved = old.starts_at !== starts;
    sqlite.prepare('UPDATE interviews SET app_id=?, round=?, type=?, starts_at=?, tz=?, duration_min=?, contact=?, meeting_url=?, address=?, status=?, notes=?, reminded_24h=?, reminded_1h=?, updated=? WHERE id=?')
      .run(body.app_id, round, body.type, starts, tz, Number(body.duration_min) || 60, s(body.contact), s(body.meeting_url), s(body.address), status, s(body.notes, 4000), moved ? 0 : old.reminded_24h, moved ? 0 : old.reminded_1h, now, id);
    return { id: Number(id), moved, previous: old };
  }
  const r = sqlite.prepare('INSERT INTO interviews (app_id, round, type, starts_at, tz, duration_min, contact, meeting_url, address, status, notes, created, updated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(body.app_id, round, body.type, starts, tz, Number(body.duration_min) || 60, s(body.contact), s(body.meeting_url), s(body.address), status, s(body.notes, 4000), now, now);
  return { id: Number(r.lastInsertRowid) };
}
export const upcomingInterviews = (sqlite, days = 30) => sqlite.prepare("SELECT * FROM interviews WHERE status IN ('scheduled','rescheduled') AND starts_at >= ? AND starts_at <= ? ORDER BY starts_at").all(new Date(Date.now() - 2 * 3600000).toISOString(), new Date(Date.now() + days * 86400000).toISOString());
