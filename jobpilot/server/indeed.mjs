// Indeed job-alert e-mails -> job leads (Mohamed, 2026-12-13: "trigger Indeed emails that I receive and find those jobs").
// The Outlook bridge reads ONLY the alert mails (sender *@jobalert.indeed.com), read-only. Each job card becomes a lead in
// data/jobpilot/indeed-leads.json; the Job Researcher finds and verifies each lead (Indeed pages are usually blocked, so
// on the company site or another board) and records it with the normal add-vacancy path, then closes the lead.
// Personalised tracking links (pagead/...) are never stored: only the public job key (jk) when the card has one.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const LEADS_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data/jobpilot/indeed-leads.json');
const ALERT_SENDER = /@jobalert\.indeed\.com$/i;

const decode = (s) => s.replace(/&nbsp;|&emsp;|&ensp;|&shy;|&#8199;|&#847;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n));
const clean = (s) => decode(String(s || '')).replace(/\s+/g, ' ').trim();

// One alert e-mail's HTML -> [{jk, title, company, location, salary, age}]
export function parseAlert(html) {
  let h = String(html || '').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<div style="display:none[\s\S]*?<\/div>/gi, '');
  h = h.replace(/<a\s[^>]*href="([^"]+)"[^>]*>/gi, (_, u) => { const jk = (decode(u).match(/[?&]jk=([0-9a-f]{8,})/i) || [])[1]; return jk ? `\n@@JOB:${jk}@@ ` : /\/pagead\//i.test(u) ? '\n@@JOB:-@@ ' : '\n@@LINK@@ '; });
  const lines = h.replace(/<\/(td|tr|p|div|h\d|li|table)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ').split('\n').map(clean).filter(Boolean);
  const jobs = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^@@JOB:([0-9a-f]+|-)@@\s*(.*)$/i); if (!m) continue;
    const title = m[2] || '';
    const next = [];
    for (let j = i + 1; j < lines.length && next.length < 6 && !lines[j].startsWith('@@'); j++) next.push(lines[j]);
    if (!title || next.length < 2) continue;
    let [company, location, ...rest] = next;
    // Older alert layout: "Company 4.1 - City, Region" on one line (rating included), the salary on the next.
    const split = company.match(/^(.*?)(?:\s\d(?:[.,]\d)?)?\s-\s(.+)$/);
    if (split && (/€|…|\.\.\./.test(location) || location.length > 60)) { rest = [location, ...rest]; company = split[1]; location = split[2]; }
    company = company.replace(/\s\d(?:[.,]\d)?$/, '');
    jobs.push({ jk: m[1] === '-' ? '' : m[1].toLowerCase(), title, company, location, salary: rest.find(x => /€|eur/i.test(x)) || '', age: rest.find(x => /fa$|oggi|ieri|ago$|today/i.test(x)) || '' });
  }
  return jobs;
}

export const leadKey = (j) => j.jk ? `jk:${j.jk}` : 'h:' + crypto.createHash('sha1').update(`${j.company}|${j.title}`.toLowerCase()).digest('hex').slice(0, 12);

export function readLeads(file = LEADS_FILE) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { leads: [], seen_messages: [] }; }
}
function writeLeads(data, file = LEADS_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8'); fs.renameSync(tmp, file);
}

// mails: [{message_id, from, subject, received, html}] from the bridge. tracker: the loaded tracker (for dedup).
export function ingestAlerts(mails, tracker, { file = LEADS_FILE, now = new Date() } = {}) {
  const data = readLeads(file);
  const seenMsg = new Set(data.seen_messages || []);
  const known = new Map(data.leads.map(l => [l.key, l]));
  const vacUrls = (tracker?.Vacancies || []).map(v => String(v.url || '') + ' ' + String(v.notes || '')).join('\n').toLowerCase();
  const vacKeys = new Set((tracker?.Vacancies || []).map(v => `${v.company_key || ''}|${String(v.title || '').toLowerCase()}`));
  let added = 0, mailsRead = 0;
  for (const m of mails || []) {
    if (!ALERT_SENDER.test(String(m.from || ''))) continue;
    const mid = m.message_id || `entry:${m.entry_id}`;
    if (seenMsg.has(mid)) continue;
    seenMsg.add(mid); mailsRead++;
    for (const j of parseAlert(m.html)) {
      const key = leadKey(j);
      const prev = known.get(key);
      if (prev) { prev.alerts = (prev.alerts || 1) + 1; prev.last_seen = String(m.received || '').slice(0, 10); continue; }
      const inTracker = (j.jk && vacUrls.includes(j.jk)) || vacKeys.has(`${j.company.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()}|${j.title.toLowerCase()}`);
      const lead = { key, jk: j.jk, title: j.title, company: j.company, location: j.location, salary: j.salary, age_in_alert: j.age,
        indeed_url: j.jk ? `https://it.indeed.com/viewjob?jk=${j.jk}` : '', alert_subject: clean(m.subject).slice(0, 200), alert_date: String(m.received || '').slice(0, 10),
        found: now.toISOString().slice(0, 10), alerts: 1, status: inTracker ? 'in-tracker' : 'new', vacancy_id: '', note: inTracker ? 'Already in the tracker when the alert arrived.' : '' };
      data.leads.push(lead); known.set(key, lead); if (!inTracker) added++;
    }
  }
  data.seen_messages = [...seenMsg].slice(-500);
  data.updated = now.toISOString();
  writeLeads(data, file);
  return { mails_read: mailsRead, new_leads: added, open_leads: data.leads.filter(l => l.status === 'new').length };
}

// Close a lead (the Job Researcher, via tools/indeed-leads.mjs): status 'recorded' (with vacancy_id) or 'skipped' (with reason).
export function closeLead(key, { status, vacancy_id = '', note = '' }, file = LEADS_FILE) {
  if (!['recorded', 'skipped', 'new'].includes(status)) throw new Error('status must be recorded, skipped or new');
  if (status === 'recorded' && !/^V-\d+$/.test(vacancy_id)) throw new Error('recorded needs --vacancy V-xxxx');
  if (status === 'skipped' && !note) throw new Error('skipped needs --note "<reason>"');
  const data = readLeads(file);
  const l = data.leads.find(x => x.key === key || x.jk === key); if (!l) throw new Error(`Unknown lead ${key}`);
  Object.assign(l, { status, vacancy_id, note, closed: new Date().toISOString().slice(0, 10) });
  writeLeads(data, file);
  return l;
}
