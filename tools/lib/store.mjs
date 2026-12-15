// Shared tracker store: the single source of truth for the job-search system.
// All agents read/write the tracker ONLY through tools/tracker.mjs, which uses this module.
// Guarantees: schema validation, duplicate detection, approval gate, daily backup,
// atomic save, single-writer lock, activity log.
import ExcelJS from 'exceljs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const TRACKER = process.env.JOBSEARCH_TRACKER || path.join(ROOT, 'data', 'JobSearch_Tracker.xlsx');
const BACKUP_DIR = path.join(path.dirname(TRACKER), 'backups');
const LOCK = TRACKER + '.lock';

// ---------------------------------------------------------------- schema
export const STATUS = {
  vacancy: ['Discovered', 'Verified', 'Shortlisted', 'Approved', 'Applied', 'Dismissed', 'Expired', 'Unverified (legacy)'],
  application: ['Draft', 'Awaiting approval', 'Approved', 'Applied', 'Acknowledged', 'Screening', 'Assessment',
    'Interview', 'Offer', 'Accepted', 'Rejected', 'Withdrawn', 'Declined by Mohamed', 'No response', 'Closed - project on hold', 'Closed before applying'],
  outbox: ['Draft', 'Awaiting approval', 'Approved', 'Sent by user', 'Rejected by Mohamed', 'Superseded', 'Discarded', 'Research required'],
  // Employer contact research (Mohamed, 2026-12-06): a follow-up e-mail is prepared only for a verified recruitment recipient.
  research: ['Research required', 'Research in progress', 'Blocked', 'Contact found', 'Discarded'],
  task: ['claimed', 'done', 'failed', 'cancelled'],
  verification: ['Verified', 'Unverified', 'Expired', 'Unreachable'],
  workMode: ['Remote', 'Hybrid', 'On-site', 'Unknown'],
  dateConfidence: ['exact', 'ambiguous', 'missing'],
};
export const OPEN_APP_STATUSES = ['Applied', 'Acknowledged', 'Screening', 'Assessment', 'Interview', 'Offer'];
export const CLOSED_APP_STATUSES = ['Accepted', 'Rejected', 'Withdrawn', 'Declined by Mohamed', 'No response', 'Closed - project on hold', 'Closed before applying'];
export const ACTIVE_DRAFT_STATUSES = ['Draft', 'Awaiting approval', 'Approved'];
export const DRAFT_KINDS = ['followup1', 'followup2', 'thank-you', 'outreach', 'reply', 'cover-letter', 'application-email', 'referral', 'other'];

export const SHEETS = {
  Vacancies: { id: 'vacancy_id', prefix: 'V', cols: ['vacancy_id', 'discovered_date', 'company', 'title', 'location', 'work_mode', 'language', 'seniority', 'contract', 'salary', 'source', 'url', 'posting_date', 'verified_date', 'verification', 'fit_score', 'fit_reason', 'gaps', 'status', 'shortlisted_date', 'user_decision', 'origin', 'notes', 'company_key', 'url_key', 'updated_date', 'apply_method'] },
  Applications: { id: 'app_id', prefix: 'A', cols: ['app_id', 'vacancy_id', 'company', 'title', 'location', 'work_mode', 'source', 'url', 'applied_date', 'date_confidence', 'channel', 'cv_version', 'cover_letter', 'status', 'status_date', 'last_contact_date', 'next_action', 'next_action_date', 'followups_sent', 'contact_ids', 'approval_id', 'origin', 'notes', 'company_key', 'url_key'] },
  Contacts: { id: 'contact_id', prefix: 'C', cols: ['contact_id', 'name', 'company', 'role', 'city', 'linkedin_url', 'email', 'phone', 'related_app_ids', 'related_url', 'outreach_status', 'outreach_date', 'info_source', 'origin', 'notes', 'company_key', 'email_verification', 'contact_purpose'] },
  Interactions: { id: 'interaction_id', prefix: 'I', cols: ['interaction_id', 'date', 'app_id', 'contact_id', 'type', 'direction', 'summary', 'outcome', 'created_by', 'origin'] },
  Approvals: { id: 'approval_id', prefix: 'P', cols: ['approval_id', 'timestamp', 'subject_type', 'subject_id', 'decision', 'decided_by', 'instruction', 'notes', 'content_hash'] },
  Outbox: { id: 'draft_id', prefix: 'D', cols: ['draft_id', 'created', 'app_id', 'contact_id', 'kind', 'channel', 'to', 'subject', 'file', 'status', 'version', 'body_hash', 'approved_hash', 'approval_id', 'sent_date', 'created_by', 'notes'] },
  Documents: { id: 'doc_id', prefix: 'F', cols: ['doc_id', 'name', 'type', 'language', 'path', 'version', 'target_role', 'status', 'notes'] },
  Shortlist: { id: 'row', prefix: 'S', cols: ['row', 'date', 'rank', 'vacancy_id', 'company', 'title', 'location', 'work_mode', 'fit_score', 'why', 'url', 'verified_date', 'user_decision'] },
  Review_History: { id: 'history_id', prefix: 'H', cols: ['history_id', 'timestamp', 'item_type', 'item_id', 'action', 'by', 'via', 'version', 'details', 'snapshot'] },
  Contact_Research: { id: 'research_id', prefix: 'R', cols: ['research_id', 'created', 'company', 'company_key', 'app_ids', 'status', 'official_site', 'careers_url', 'contact_ids', 'alternatives', 'sources', 'reason', 'draft_ids', 'updated', 'by', 'notes'] },
  Tasks: { id: 'task_id', prefix: 'T', cols: ['task_id', 'type', 'subject_id', 'agent', 'status', 'claimed_at', 'finished_at', 'parent_task', 'result'] },
  Activity_Log: { id: 'log_id', prefix: 'L', cols: ['log_id', 'timestamp', 'agent', 'task_id', 'action', 'entity', 'entity_id', 'details'] },
};
const DATE_COLS = new Set(['discovered_date', 'posting_date', 'updated_date', 'verified_date', 'shortlisted_date', 'applied_date', 'status_date', 'last_contact_date', 'next_action_date', 'outreach_date', 'date', 'created', 'sent_date']);
const URL_COLS = new Set(['url', 'linkedin_url', 'related_url']);

// ---------------------------------------------------------------- helpers
export const today = () => isoDate(new Date());
export const localStamp = () => { const d = new Date(); return isoDate(d) + ' ' + d.toTimeString().slice(0, 8); };
export function isoDate(d) {
  if (!d) return '';
  if (typeof d === 'string') return d.slice(0, 10);
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
export function addBusinessDays(iso, n) {
  const d = new Date(iso + 'T12:00:00');
  let left = n;
  while (left > 0) { d.setDate(d.getDate() + 1); const w = d.getDay(); if (w !== 0 && w !== 6) left--; }
  return isoDate(d);
}
export function daysBetween(a, b) { return Math.round((new Date(b + 'T12:00:00') - new Date(a + 'T12:00:00')) / 86400000); }

const LEGAL = /\b(s\.?\s?r\.?\s?l\.?s?|s\.?\s?p\.?\s?a\.?|s\.?\s?a\.?\s?s\.?|s\.?\s?n\.?\s?c\.?|srls|spa|srl|ltd|inc|gmbh|group|gruppo|italia|italy|it)\b/g;
export function companyKey(name) {
  if (!name) return '';
  return String(name).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/\(.*?\)/g, ' ').replace(/[&]/g, ' and ').replace(LEGAL, ' ').replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}
export function titleTokens(t) {
  return new Set(String(t || '').toLowerCase().replace(/\.net/g, 'dotnet').replace(/c#/g, 'csharp')
    .split(/[^a-z0-9]+/).filter(w => w.length > 1 && !['the', 'and', 'per', 'di', 'da', 'il', 'la', 'm', 'f'].includes(w)));
}
export function titleSimilarity(a, b) {
  const A = titleTokens(a), B = titleTokens(b);
  if (!A.size || !B.size) return 0;
  let inter = 0; for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}
// Canonical key for a job posting URL. Generic career pages return '' (not usable for dedupe).
export function urlKey(u) {
  if (!u) return '';
  let s = String(u).trim();
  if (!/^https?:\/\//i.test(s)) return '';
  let url; try { url = new URL(s); } catch { return ''; }
  const host = url.hostname.replace(/^www\.|^it\.|^m\./, '').toLowerCase();
  let m;
  if (host.includes('linkedin.com') && (m = url.pathname.match(/\/jobs\/view\/(?:[^/]*?-)?(\d{6,})/))) return 'linkedin:' + m[1];
  if (host.includes('linkedin.com') && url.searchParams.get('currentJobId')) return 'linkedin:' + url.searchParams.get('currentJobId');
  if (host.includes('indeed.') && url.searchParams.get('jk')) return 'indeed:' + url.searchParams.get('jk');
  if (host.includes('iprogrammatori.it') && (m = url.pathname.match(/_(\d+)\.aspx/))) return 'iprogrammatori:' + m[1];
  if (host.includes('capgemini.com') && (m = url.pathname.match(/\/jobs\/(\d+)/))) return 'capgemini:' + m[1];
  if (host.includes('accenture.com') && url.searchParams.get('id')) return 'accenture:' + url.searchParams.get('id').replace(/_.*$/, '');
  if (host.includes('infojobs.it') && (m = url.pathname.match(/of-i([a-z0-9]+)/i))) return 'infojobs:' + m[1];
  const p = url.pathname.replace(/\/+$/, '').toLowerCase();
  // generic career/landing pages are not specific postings
  if (!p || /^\/(it|en|it-it|en-us)?\/?(careers?|lavora-con-noi|jobs|join-us|posizioni-aperte|opportunita-lavoro)?$/.test(p) || /careers\/join-us$|\/careers$|\/posizioni-aperte$/.test(p)) return '';
  if (host === 'careers.smartrecruiters.com' && p.split('/').filter(Boolean).length < 2) return '';
  const keep = ['id', 'jobid', 'job', 'ID'].map(k => url.searchParams.get(k)).filter(Boolean).join(',');
  return host + p + (keep ? '?' + keep : '');
}

// ---------------------------------------------------------------- load / save
function cellToValue(v, col) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return isoDate(v);
  if (typeof v === 'object') {
    if (v.richText) return v.richText.map(t => t.text).join('');
    if (v.hyperlink) return URL_COLS.has(col) ? v.hyperlink : (v.text ?? v.hyperlink);
    if (v.text !== undefined) return String(v.text);
    if (v.result !== undefined) return v.result instanceof Date ? isoDate(v.result) : v.result;
    return '';
  }
  return v;
}

export async function load(file = TRACKER) {
  const db = {}; for (const s of Object.keys(SHEETS)) db[s] = [];
  db._extraCols = {};
  if (!fs.existsSync(file)) return db;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  for (const name of Object.keys(SHEETS)) {
    const ws = wb.getWorksheet(name); if (!ws) continue;
    const headers = [];
    ws.getRow(1).eachCell({ includeEmpty: true }, (c, i) => { headers[i] = String(c.value ?? '').trim(); });
    db._extraCols[name] = headers.filter(h => h && !SHEETS[name].cols.includes(h));
    ws.eachRow((row, r) => {
      if (r === 1) return;
      const o = {};
      headers.forEach((h, i) => { if (h) o[h] = cellToValue(row.getCell(i).value, h); });
      if (Object.values(o).some(v => v !== '' && v !== null)) db[name].push(o);
    });
  }
  return db;
}

const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F3864' } };
const WIDTH = { company: 26, title: 38, url: 40, notes: 50, fit_reason: 45, gaps: 30, summary: 50, details: 60, why: 50, next_action: 34, instruction: 40, linkedin_url: 36, related_url: 36, file: 40, path: 50, name: 26, role: 30, location: 20 };

export async function save(db, file = TRACKER) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'JobSearch system'; wb.created = new Date();
  // README sheet first
  const readme = wb.addWorksheet('README');
  [['JobSearch Tracker: single source of truth (Mohamed Mousa, Italy job search)'], [''],
  ['Agents write here only via:  node tools/tracker.mjs <command>   (see docs/OPERATING_GUIDE.md)'],
  ['You may edit values in Excel (status, notes, user_decision). Formatting is regenerated on each save.'],
  ['Close this file (or open it Read-only) when scheduled tasks run, otherwise saves are retried and may fail.'],
  ['Applications marked Applied need an approval in sheet Approvals (except legacy imports).'],
  ['Original workbooks are untouched; backups in backups/original-workbooks-2026-12-05.'],
  ['Generated: ' + new Date().toISOString()]].forEach(r => readme.addRow(r));
  readme.getColumn(1).width = 110; readme.getRow(1).font = { bold: true, size: 14 };
  for (const [name, def] of Object.entries(SHEETS)) {
    const extra = db._extraCols?.[name] || [];
    const cols = [...def.cols, ...extra];
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }] });
    ws.columns = cols.map(c => ({ header: c, key: c, width: WIDTH[c] || (DATE_COLS.has(c) ? 12 : 16) }));
    const hr = ws.getRow(1);
    hr.font = { bold: true, color: { argb: 'FFFFFFFF' } }; hr.fill = HEADER_FILL; hr.alignment = { vertical: 'middle' };
    for (const rec of db[name]) {
      const row = ws.addRow(cols.map(c => {
        const v = rec[c];
        if (v === undefined || v === null || v === '') return null;
        if (URL_COLS.has(c) && /^https?:\/\//.test(v)) return { text: String(v), hyperlink: String(v) };
        if (DATE_COLS.has(c) && /^\d{4}-\d{2}-\d{2}$/.test(v)) { const [y, m, d] = v.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d, 12)); }
        if (c === 'fit_score' || c === 'followups_sent' || c === 'rank') { const n = Number(v); return Number.isFinite(n) ? n : v; }
        return v;
      }));
      cols.forEach((c, i) => { if (DATE_COLS.has(c)) row.getCell(i + 1).numFmt = 'yyyy-mm-dd'; if (URL_COLS.has(c)) row.getCell(i + 1).font = { color: { argb: 'FF0563C1' }, underline: true }; });
    }
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
    // dropdowns for status columns (helps manual edits in Excel)
    const list = { Vacancies: { status: STATUS.vacancy, verification: STATUS.verification, work_mode: STATUS.workMode }, Applications: { status: STATUS.application, work_mode: STATUS.workMode, date_confidence: STATUS.dateConfidence }, Outbox: { status: STATUS.outbox }, Contact_Research: { status: STATUS.research } }[name] || {};
    for (const [col, values] of Object.entries(list)) {
      const idx = cols.indexOf(col) + 1; if (!idx) continue;
      const letter = ws.getColumn(idx).letter;
      for (let r = 2; r <= Math.max(db[name].length + 200, 300); r++) {
        ws.getCell(`${letter}${r}`).dataValidation = { type: 'list', allowBlank: true, formulae: ['"' + values.join(',') + '"'] };
      }
    }
    if (name === 'Applications') {
      const idx = cols.indexOf('next_action_date') + 1; const L = ws.getColumn(idx).letter;
      ws.addConditionalFormatting({ ref: `${L}2:${L}${db[name].length + 200}`, rules: [{ type: 'expression', formulae: [`AND(${L}2<>"",${L}2<=TODAY())`], style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFC7CE' } } } }] });
    }
  }

  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '.xlsx';
  await wb.xlsx.writeFile(tmp);
  let lastErr;
  for (let i = 0; i < 12; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e) { lastErr = e; await new Promise(r => setTimeout(r, 5000)); }
  }
  fs.rmSync(tmp, { force: true });
  throw new Error(`Cannot replace ${file} (${lastErr?.code}). Is it open in Excel? Close it or open it Read-only, then retry.`);
}

// ---------------------------------------------------------------- backups (C3, approved by Mohamed 2026-12-05)
// Backups are NEVER deleted automatically: only Mohamed deletes them, by hand.
// Every copy is recorded in data/backups/manifest.jsonl with its SHA-256 and size, and verified after writing.
const backupDir = (file) => path.join(path.dirname(file), 'backups');
const sha256File = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const stampNow = () => { const d = new Date(); return `${isoDate(d)}_${d.toTimeString().slice(0, 8).replace(/:/g, '')}`; };
export const LOW_DISK_GB = 5;
export function diskStatus(dir = ROOT) {
  try {
    const s = fs.statfsSync(dir); const free = s.bavail * s.bsize, total = s.blocks * s.bsize;
    const low = free < LOW_DISK_GB * 1024 ** 3 || free / total < 0.05;
    return { free_gb: +(free / 1024 ** 3).toFixed(1), total_gb: +(total / 1024 ** 3).toFixed(1), low, warning: low ? `Low disk space: ${(free / 1024 ** 3).toFixed(1)} GB free` : '' };
  } catch (e) { return { free_gb: null, total_gb: null, low: false, warning: `disk status unavailable: ${e.code || e.message}` }; }
}
function recordBackup(file, target, reason) {
  const entry = { file: path.basename(target), created: localStamp(), reason, size: fs.statSync(target).size, sha256: sha256File(target), source_sha256: sha256File(file) };
  entry.copy_ok = entry.sha256 === entry.source_sha256;
  fs.appendFileSync(path.join(backupDir(file), 'manifest.jsonl'), JSON.stringify(entry) + '\n');
  return entry;
}
// First write of the day: one copy named tracker-YYYY-MM-DD.xlsx (unchanged behaviour, minus the old 45-day deletion).
export function dailyBackup(file = TRACKER) {
  if (!fs.existsSync(file)) return null;
  fs.mkdirSync(backupDir(file), { recursive: true });
  const target = path.join(backupDir(file), `tracker-${today()}.xlsx`);
  if (!fs.existsSync(target)) { fs.copyFileSync(file, target); recordBackup(file, target, 'daily'); }
  return target;
}
// A timestamped copy, taken before important changes (decisions, edits, sends) and by the nightly job.
// Call it while holding the tracker lock (inside transact) or from a command that takes the lock.
export function backupNow(reason = 'manual', file = TRACKER) {
  if (!fs.existsSync(file)) return null;
  fs.mkdirSync(backupDir(file), { recursive: true });
  const safe = String(reason).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'manual';
  let target = path.join(backupDir(file), `tracker-${stampNow()}-${safe}.xlsx`);
  for (let i = 2; fs.existsSync(target); i++) target = target.replace(/(-\d+)?\.xlsx$/, `-${i}.xlsx`);
  fs.copyFileSync(file, target);
  return { path: target, ...recordBackup(file, target, reason), disk: diskStatus(path.dirname(file)) };
}
export function listBackups(file = TRACKER) {
  const dir = backupDir(file); if (!fs.existsSync(dir)) return [];
  const manifest = new Map();
  const mf = path.join(dir, 'manifest.jsonl');
  if (fs.existsSync(mf)) for (const l of fs.readFileSync(mf, 'utf8').split('\n')) { try { const e = JSON.parse(l); manifest.set(e.file, e); } catch { /* skip */ } }
  return fs.readdirSync(dir).filter(f => /^tracker-.*\.xlsx$/.test(f)).sort().map(f => {
    const st = fs.statSync(path.join(dir, f)); const m = manifest.get(f);
    return { file: f, size: st.size, modified: st.mtime.toISOString(), reason: m?.reason || '(before manifest)', sha256: m?.sha256 || '', created: m?.created || '' };
  });
}
// Verification: the file still matches the SHA-256 recorded when it was written, AND it opens as a tracker workbook.
export async function verifyBackup(name, file = TRACKER) {
  const f = path.join(backupDir(file), path.basename(name));
  if (!fs.existsSync(f)) return { file: name, ok: false, error: 'missing' };
  const rec = listBackups(file).find(b => b.file === path.basename(name));
  const hash = sha256File(f);
  const hashOk = rec?.sha256 ? rec.sha256 === hash : null;
  try {
    const db = await load(f);
    const counts = Object.fromEntries(Object.keys(SHEETS).map(s => [s, db[s].length]));
    return { file: path.basename(f), ok: hashOk !== false, hash_matches_manifest: hashOk, opens: true, counts };
  } catch (e) { return { file: path.basename(f), ok: false, hash_matches_manifest: hashOk, opens: false, error: e.message }; }
}

export async function withLock(fn) {
  const deadline = Date.now() + 120000;
  while (true) {
    try { fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' }); break; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { const l = JSON.parse(fs.readFileSync(LOCK, 'utf8')); if (Date.now() - l.at > 600000) { fs.rmSync(LOCK, { force: true }); continue; } } catch { fs.rmSync(LOCK, { force: true }); continue; }
      if (Date.now() > deadline) throw new Error('Tracker is locked by another process (' + LOCK + ')');
      await new Promise(r => setTimeout(r, 1000));
    }
  }
  try { return await fn(); } finally { fs.rmSync(LOCK, { force: true }); }
}

// Transaction: lock -> backup -> load -> mutate -> save
export async function transact(fn, file = TRACKER) {
  return withLock(async () => {
    dailyBackup(file);
    const db = await load(file);
    const result = await fn(db);
    await save(db, file);
    return result;
  });
}

export function nextId(db, sheet) {
  const { id, prefix } = SHEETS[sheet];
  let max = 0;
  for (const r of db[sheet]) { const m = String(r[id] || '').match(/(\d+)$/); if (m) max = Math.max(max, Number(m[1])); }
  return `${prefix}-${String(max + 1).padStart(4, '0')}`;
}

export function log(db, { agent = 'system', task_id = '', action, entity = '', entity_id = '', details = '' }) {
  db.Activity_Log.push({ log_id: nextId(db, 'Activity_Log'), timestamp: localStamp(), agent, task_id, action, entity, entity_id, details: typeof details === 'string' ? details : JSON.stringify(details) });
}

// ---------------------------------------------------------------- duplicate check
// Returns { verdict: 'OK'|'WARN'|'BLOCK', reasons:[], matches:[] }
export function duplicateCheck(db, { company, title, url }, excludeApp = '') {
  const ck = companyKey(company), uk = urlKey(url);
  const reasons = [], matches = [];
  let verdict = 'OK';
  if (uk) {
    for (const a of db.Applications) {
      if (a.app_id !== excludeApp && a.url_key === uk && a.status !== 'Draft' && a.status !== 'Closed before applying') {
        verdict = 'BLOCK'; reasons.push(`Already applied to this exact posting (${a.app_id}, status ${a.status})`); matches.push(a.app_id);
      }
    }
    for (const v of db.Vacancies) if (v.url_key === uk) { matches.push(v.vacancy_id); if (verdict === 'OK') { verdict = 'WARN'; } reasons.push(`Posting already in Vacancies as ${v.vacancy_id} (${v.status})`); }
  }
  if (ck) {
    const sameCo = db.Applications.filter(a => a.company_key && (a.company_key === ck || (ck.length > 3 && (a.company_key.startsWith(ck + ' ') || ck.startsWith(a.company_key + ' ')))));
    for (const a of sameCo) {
      if (a.app_id === excludeApp || matches.includes(a.app_id)) continue;
      const sim = titleSimilarity(title, a.title);
      const recent = a.applied_date && daysBetween(a.applied_date, today()) <= 120;
      if (sim >= 0.6 && verdict !== 'BLOCK') { verdict = 'WARN'; reasons.push(`Same company, similar role already applied: ${a.app_id} "${a.title}" (${a.applied_date || 'no date'}, ${a.status}), similarity ${sim.toFixed(2)}`); matches.push(a.app_id); }
      else if (recent && verdict === 'OK') { verdict = 'WARN'; reasons.push(`Applied to this company in the last 120 days: ${a.app_id} "${a.title}" (${a.applied_date})`); matches.push(a.app_id); }
      else if (!recent && sim < 0.6) { reasons.push(`Info: earlier application to same company ${a.app_id} "${a.title}" (${a.applied_date || 'no date'})`); }
    }
  }
  return { verdict, reasons, matches, company_key: ck, url_key: uk };
}

// ---------------------------------------------------------------- follow-up rules
// Applied/Acknowledged: follow-up #1 at +7 business days, #2 at +14, No response at +30 calendar days.
export function computeNextAction(app, ref = today()) {
  const s = app.status;
  if (CLOSED_APP_STATUSES.includes(s)) return { next_action: '', next_action_date: '' };
  const base = app.last_contact_date || app.applied_date;
  if (s === 'Acknowledged' && base && daysBetween(base, ref) > 30) return { next_action: 'Ask Mohamed: outcome after the recorded reply (do not auto-close)', next_action_date: ref };
  if (['Applied', 'Acknowledged'].includes(s)) {
    if (!base) return { next_action: 'Applied date not recorded: draft follow-up #1 for approval (or mark No response if no longer relevant)', next_action_date: ref };
    const n = Number(app.followups_sent || 0);
    if (daysBetween(base, ref) >= 30 && n >= 1) return { next_action: 'Mark No response (30+ days, follow-up sent) unless news', next_action_date: ref };
    if (daysBetween(app.applied_date || base, ref) >= 45) return { next_action: 'Mark No response (45+ days without reply)', next_action_date: ref };
    // Follow-up workflow starts right after the submission (Mohamed, 2026-12-06): research the employer, draft follow-up #1.
    // A follow-up is drafted only once a verified recruitment recipient exists (Contact_Research), never "to unknown".
    if (n === 0) return { next_action: 'Research the employer contact; draft follow-up #1 only for a verified recruitment recipient', next_action_date: base };
    if (n === 1) return { next_action: 'Draft follow-up #2 for approval', next_action_date: addBusinessDays(base, 7) };
    return { next_action: 'Mark No response if no reply', next_action_date: addBusinessDays(base, 10) };
  }
  if (['Screening', 'Assessment', 'Interview'].includes(s)) {
    if (base && daysBetween(base, ref) > 60) return { next_action: 'Stale process (60+ days): ask Mohamed for outcome, then close or follow up', next_action_date: ref };
    return { next_action: 'Prepare / check next step; thank-you within 24h after any interview', next_action_date: base ? addBusinessDays(base, 5) : ref };
  }
  if (s === 'Offer') return { next_action: 'Review offer with Mohamed (decision needed)', next_action_date: ref };
  if (['Draft', 'Awaiting approval'].includes(s)) return { next_action: 'Awaiting Mohamed approval', next_action_date: ref };
  if (s === 'Approved') return { next_action: 'Mohamed submits application, then mark Applied', next_action_date: ref };
  return { next_action: app.next_action || '', next_action_date: app.next_action_date || '' };
}

// ---------------------------------------------------------------- drafts (one message per file) + history
export const hashText = (t) => crypto.createHash('sha256').update(String(t).replace(/\r\n/g, '\n').trim()).digest('hex').slice(0, 16);
export const resolvePath = (p) => (path.isAbsolute(p) ? p : path.join(ROOT, p));
export const relPath = (p) => path.relative(ROOT, resolvePath(p)).replace(/\\/g, '/');

// Draft file format:
// ---
// key: value          (to, channel, subject, kind, app_id, ...)
// ---
// <body>
export function readDraft(file) {
  const raw = fs.readFileSync(resolvePath(file), 'utf8').replace(/\r\n/g, '\n');
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  const meta = {};
  if (m) for (const line of m[1].split('\n')) { const i = line.indexOf(':'); if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  const body = (m ? m[2] : raw).trim();
  return { meta, body, raw, hash: hashText(raw) };
}
export function writeDraft(file, meta, body) {
  const head = Object.entries(meta).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}: ${String(v).replace(/\n/g, ' ')}`).join('\n');
  fs.mkdirSync(path.dirname(resolvePath(file)), { recursive: true });
  fs.writeFileSync(resolvePath(file), `---\n${head}\n---\n${String(body).trim()}\n`);
}
// Keeps every version of an edited item: outbox/.versions/<id>.v<n>.md
export function snapshot(itemId, version, file) {
  const dir = process.env.JOBSEARCH_VERSIONS_DIR || path.join(ROOT, 'outbox', '.versions');
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `${itemId}.v${version}${path.extname(file) || '.md'}`);
  fs.copyFileSync(resolvePath(file), target);
  return relPath(target);
}
export function history(db, { item_type, item_id, action, by = 'system', via = '', version = '', details = '', snapshot: snap = '' }) {
  db.Review_History.push({ history_id: nextId(db, 'Review_History'), timestamp: localStamp(), item_type, item_id, action, by, via, version: String(version ?? ''), details: typeof details === 'string' ? details : JSON.stringify(details), snapshot: snap });
}
