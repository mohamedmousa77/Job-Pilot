// Classic Outlook (COM) integration through outlook/outlook.ps1. Mohamed's Gmail account is configured in Outlook
// (IMAP). JobPilot reads and lists ONLY the "Job Search" folders (see the privacy notes in outlook.ps1).
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { companyKey } from '../../tools/lib/store.mjs';

const PS1 = path.join(path.dirname(fileURLToPath(import.meta.url)), 'outlook', 'outlook.ps1');

export function bridge(command, input = null, { timeoutMs = 120000 } = {}) {
  if (process.env.JOBPILOT_OUTLOOK_FAKE) return import(process.env.JOBPILOT_OUTLOOK_FAKE).then(m => m.default(command, input));
  return new Promise((resolve) => {
    let file = '';
    if (input) { file = path.join(os.tmpdir(), `jp-ol-${crypto.randomBytes(6).toString('hex')}.json`); fs.writeFileSync(file, JSON.stringify(input), 'utf8'); }
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS1, command, ...(file ? ['-JsonFile', file] : [])];
    execFile('powershell.exe', args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 20 * 1024 * 1024 }, (err, stdout) => {
      if (file) fs.rmSync(file, { force: true });
      const line = String(stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';
      try { resolve(JSON.parse(line)); }
      catch { resolve({ ok: false, error: err?.killed ? 'timeout' : 'bridge_error', message: err?.killed ? 'Outlook did not answer in time.' : `Outlook bridge failed${err ? `: ${String(err.message).split('\n')[0]}` : ''}` }); }
    });
  });
}

const FREE_MAIL = /@(gmail|googlemail|outlook|hotmail|live|yahoo|libero|virgilio|tiscali|alice|icloud|me|aol|proton|protonmail|tim|fastweb|email)\./i;
const domainOf = (addr) => (String(addr || '').toLowerCase().match(/@([a-z0-9.-]+)/) || [])[1] || '';
const baseSubject = (s) => String(s || '').replace(/^\s*((re|r|fw|fwd|i|inoltra|aw|wg|tr)\s*:\s*)+/i, '').trim().toLowerCase();

// Match one incoming message to an application. Returns {app_id, reason} or null. Order = most reliable first.
export function matchReply(m, { db, sent }) {
  if (m.in_reply_to) { const s = sent.find(x => x.message_id && x.message_id === m.in_reply_to); if (s?.app_id) return { app_id: s.app_id, reason: 'reply to a message JobPilot sent (In-Reply-To)' }; }
  const bs = baseSubject(m.subject);
  if (bs) { const s = sent.find(x => x.app_id && baseSubject(x.subject) === bs); if (s) return { app_id: s.app_id, reason: 'same subject as a message JobPilot sent' }; }
  const from = String(m.from || '').toLowerCase();
  const c = db.Contacts.find(x => x.email && String(x.email).toLowerCase() === from);
  if (c) { const ids = String(c.related_app_ids || '').split(/[,;\s]+/).filter(Boolean); const app = latestApp(db, ids); if (app) return { app_id: app.app_id, reason: `sender is contact ${c.contact_id}` }; }
  const dom = domainOf(from);
  if (dom && !FREE_MAIL.test('@' + dom)) {
    const cd = db.Contacts.filter(x => x.email && domainOf(x.email) === dom);
    for (const x of cd) { const app = latestApp(db, String(x.related_app_ids || '').split(/[,;\s]+/).filter(Boolean)); if (app) return { app_id: app.app_id, reason: `sender domain ${dom} = contact ${x.contact_id}` }; }
    const label = dom.split('.').slice(-2, -1)[0] || '';
    if (label.length >= 4) {
      const apps = db.Applications.filter(a => a.company_key && a.company_key.replace(/\s+/g, '').includes(label));
      const app = latestApp(db, apps.map(a => a.app_id)); if (app) return { app_id: app.app_id, reason: `sender domain ${dom} matches company "${app.company}"` };
    }
  }
  return null;
}
function latestApp(db, ids) {
  const apps = db.Applications.filter(a => ids.includes(a.app_id));
  return apps.sort((a, b) => String(b.applied_date || b.status_date || '').localeCompare(String(a.applied_date || a.status_date || '')))[0] || null;
}
export { companyKey };
