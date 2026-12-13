// Mail sync: reads ONLY the Job Search folders (and, if Mohamed enabled it, Outlook-side filtered Inbox matches that
// are moved into Job Search/Employer Replies). New messages are indexed once (dedup by Message-ID), matched to an
// application, recorded ONCE in the tracker as an Interaction, and notified.
import { bridge, matchReply, CONFIRM_WORDS, isConfirmation, siteDomain, domainOf, isFreeMail, personName } from './outlook.mjs';
import * as actions from './actions.mjs';
import { getSettings, setMeta, getMeta } from './db.mjs';
import { ingestAlerts } from './indeed.mjs';

export async function syncMail({ db: sqlite, tracker, notify, logger, force = false }) {
  const s = getSettings(sqlite);
  if (!s.outlook.enabled && !force) return { ok: true, skipped: 'Outlook integration is off (Settings > Outlook).' };
  const t = await tracker();
  const sent = sqlite.prepare("SELECT message_id, subject, app_id FROM mail_index WHERE direction = 'out'").all();
  let moved = [];
  if (s.outlook.inbox_filter) {
    const submitted = new Set(t.Applications.filter(a => a.applied_date || ['Applied', 'Acknowledged', 'Screening', 'Assessment', 'Interview', 'Offer'].includes(a.status)).map(a => a.app_id));
    const senders = [...new Set(t.Contacts.filter(c => c.email && String(c.related_app_ids || '').split(/[,;\s]+/).some(id => submitted.has(id))).map(c => String(c.email).toLowerCase()))];
    const subjects = [...new Set(sent.map(x => x.subject).filter(Boolean))];
    // Confirmations after a submission (Mohamed, 2026-12-08): applications submitted in the last 45 days. Outlook matches
    // subjects that name the company AND read like an application message, or senders on the company's official domain.
    const cutoff = new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10);
    const recent = t.Applications.filter(a => a.applied_date && a.applied_date >= cutoff);
    const companies = [...new Set(recent.map(a => cleanName(a.company)).filter(n => n.length >= 4))];
    const keys = new Set(recent.map(a => a.company_key).filter(Boolean));
    const domains = [...new Set((t.Contact_Research || []).filter(r => r.official_site && keys.has(r.company_key)).map(r => siteDomain(r.official_site)).filter(d => d && d.includes('.')))];
    const r = await bridge('inbox-filter', { senders, subjects, companies, domains, confirmation_words: CONFIRM_WORDS, since: getMeta(sqlite, 'inbox_filter_last') || new Date(Date.now() - 14 * 86400000).toISOString() });   // first run: last 14 days
    if (r.ok) { moved = r.moved || []; setMeta(sqlite, 'inbox_filter_last', new Date(Date.now() - 3600000).toISOString()); } else logger?.error?.(new Error(`inbox-filter: ${r.message}`));
  }
  // Mohamed, 2026-12-13: Indeed job-alert mails -> job leads for the Job Researcher (read-only; see indeed.mjs).
  let indeed = null;
  try {
    const ia = await bridge('indeed-alerts', { since: getMeta(sqlite, 'indeed_last') || new Date(Date.now() - 14 * 86400000).toISOString() });
    if (ia.ok) {
      indeed = ingestAlerts(ia.items, t); setMeta(sqlite, 'indeed_last', new Date(Date.now() - 86400000).toISOString());
      if (indeed.new_leads) notify?.emit('indeed_leads', `indeed:${Date.now()}`, `${indeed.new_leads} new job(s) from Indeed alerts`, `${indeed.open_leads} lead(s) waiting for the Job Researcher`, '/discovery');
    } else logger?.error?.(new Error(`indeed-alerts: ${ia.message}`));
  } catch (e) { logger?.error?.(e); }
  const list = await bridge('list', { since: new Date(Date.now() - 90 * 86400000).toISOString() });
  if (!list.ok) return { ok: false, error: list.error, message: list.message };
  let added = 0, matched = 0;
  for (const m of [...(list.items || []), ...moved]) {
    const key = m.message_id || `entry:${m.entry_id}`;
    if (sqlite.prepare('SELECT 1 FROM mail_index WHERE message_id = ?').get(key)) continue;
    const dir = m.folder === 'Sent Applications' ? 'out' : 'in';
    const hit = dir === 'in' ? matchReply(m, { db: t, sent }) : null;
    sqlite.prepare('INSERT INTO mail_index (message_id, entry_id, folder, direction, from_addr, to_addr, subject, received, preview, in_reply_to, app_id, match_reason, first_seen) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(key, m.entry_id || null, m.folder, dir, m.from || null, m.to || null, m.subject || null, m.received || null, String(m.preview || '').slice(0, 4000), m.in_reply_to || null, hit?.app_id || null, hit?.reason || null, Date.now());
    added++;
    if (hit && dir === 'in') {
      matched++;
      try {
        const confirmation = isConfirmation(m);
        const r = await actions.logInteraction({ date: String(m.received || '').slice(0, 10), app_id: hit.app_id, type: confirmation ? 'application-confirmation' : 'email-reply', direction: 'in', summary: `${confirmation ? 'Confirmation' : 'E-mail'} from ${m.from}: ${m.subject}`.slice(0, 300), origin: 'outlook' });
        sqlite.prepare('UPDATE mail_index SET interaction_id = ? WHERE message_id = ?').run(r.interaction_id, key);
        // A lead for the contact research: a person's name, or an address on the company's own domain (never a no-reply,
        // never a portal's or a free-mail address). It is checked by the HR agent before any e-mail is drafted.
        const app = t.Applications.find(a => a.app_id === hit.app_id);
        const research = (t.Contact_Research || []).find(x => x.company_key && x.company_key === app?.company_key);
        const own = ownDomain(m.from, app, research);
        const name = personName(m.from_name, app?.company_key);
        if (own || name) {
          try { await actions.addResearchLead({ app_id: hit.app_id, address: own ? m.from : '', name, subject: m.subject, date: String(m.received || '').slice(0, 10), source: confirmation ? 'confirmation e-mail' : 'employer e-mail' }); }
          catch (e) { logger?.error?.(e); }
        }
        notify?.emit('employer_reply', `mail:${key}`, confirmation ? `Confirmation received for ${hit.app_id}` : `Reply about ${hit.app_id}`, `${m.from}: ${m.subject}`, `/applications/${hit.app_id}`);
      } catch (e) { logger?.error?.(e); }
    }
  }
  setMeta(sqlite, 'mail_last_sync', new Date().toISOString());
  return { ok: true, added, matched, moved_from_inbox: moved.length, indeed };
}
// The sender writes from the company's own domain: its official site (contact research) or its name in the domain.
function ownDomain(from, app, research) {
  const dom = domainOf(from); if (!dom || isFreeMail(from) || !app?.company_key) return false;
  const sd = research?.official_site ? siteDomain(research.official_site) : '';
  if (sd && (dom === sd || dom.endsWith('.' + sd))) return true;
  const label = dom.split('.').slice(-2, -1)[0] || '';
  return label.length >= 4 && app.company_key.replace(/\s+/g, '').includes(label);
}
// Company name as it appears in mails: legal forms removed ("Clariter Srl" -> "Clariter").
const cleanName = (n) => String(n || '').replace(/\(.*?\)/g, ' ').replace(/\b(s\.?\s?r\.?\s?l\.?s?|s\.?\s?p\.?\s?a\.?|s\.?\s?a\.?\s?s\.?|s\.?\s?n\.?\s?c\.?|srls?|spa|sas|snc|group|italia|italy)\b\.?/gi, ' ').replace(/["']/g, '').replace(/\s+/g, ' ').trim();
export const mailList = (sqlite, { folder = null, limit = 200 } = {}) => sqlite.prepare('SELECT message_id, folder, direction, from_addr, to_addr, subject, received, app_id, match_reason, interaction_id, substr(preview, 1, 400) AS preview FROM mail_index WHERE (? IS NULL OR folder = ?) ORDER BY received DESC LIMIT ?').all(folder, folder, limit);
export async function assignMail(sqlite, messageId, appId, tracker) {
  const row = sqlite.prepare('SELECT * FROM mail_index WHERE message_id = ?').get(messageId); if (!row) throw Object.assign(new Error('not found'), { status: 404 });
  const t = await tracker(); if (!t.Applications.some(a => a.app_id === appId)) throw Object.assign(new Error('Unknown application'), { status: 400 });
  let iid = row.interaction_id;
  if (!iid && row.direction === 'in') iid = (await actions.logInteraction({ date: String(row.received || '').slice(0, 10), app_id: appId, type: 'email-reply', direction: 'in', summary: `E-mail from ${row.from_addr}: ${row.subject}`.slice(0, 300), origin: 'outlook' })).interaction_id;
  sqlite.prepare('UPDATE mail_index SET app_id = ?, match_reason = ?, interaction_id = ? WHERE message_id = ?').run(appId, 'assigned by Mohamed', iid, messageId);
  return { ok: true, interaction_id: iid };
}
