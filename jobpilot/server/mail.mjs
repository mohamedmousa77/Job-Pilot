// Mail sync: reads ONLY the Job Search folders (and, if Mohamed enabled it, Outlook-side filtered Inbox matches that
// are moved into Job Search/Employer Replies). New messages are indexed once (dedup by Message-ID), matched to an
// application, recorded ONCE in the tracker as an Interaction, and notified.
import { bridge, matchReply } from './outlook.mjs';
import * as actions from './actions.mjs';
import { getSettings, setMeta, getMeta } from './db.mjs';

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
    const r = await bridge('inbox-filter', { senders, subjects, since: getMeta(sqlite, 'mail_last_sync') || undefined });
    if (r.ok) moved = r.moved || []; else logger?.error?.(new Error(`inbox-filter: ${r.message}`));
  }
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
        const r = await actions.logInteraction({ date: String(m.received || '').slice(0, 10), app_id: hit.app_id, type: 'email-reply', direction: 'in', summary: `E-mail from ${m.from}: ${m.subject}`.slice(0, 300), origin: 'outlook' });
        sqlite.prepare('UPDATE mail_index SET interaction_id = ? WHERE message_id = ?').run(r.interaction_id, key);
      } catch (e) { logger?.error?.(e); }
      notify?.emit('employer_reply', `mail:${key}`, `Reply about ${hit.app_id}`, `${m.from}: ${m.subject}`, `/applications/${hit.app_id}`);
    }
  }
  setMeta(sqlite, 'mail_last_sync', new Date().toISOString());
  return { ok: true, added, matched, moved_from_inbox: moved.length };
}
export const mailList = (sqlite, { folder = null, limit = 200 } = {}) => sqlite.prepare('SELECT message_id, folder, direction, from_addr, to_addr, subject, received, app_id, match_reason, interaction_id, substr(preview, 1, 400) AS preview FROM mail_index WHERE (? IS NULL OR folder = ?) ORDER BY received DESC LIMIT ?').all(folder, folder, limit);
export async function assignMail(sqlite, messageId, appId, tracker) {
  const row = sqlite.prepare('SELECT * FROM mail_index WHERE message_id = ?').get(messageId); if (!row) throw Object.assign(new Error('not found'), { status: 404 });
  const t = await tracker(); if (!t.Applications.some(a => a.app_id === appId)) throw Object.assign(new Error('Unknown application'), { status: 400 });
  let iid = row.interaction_id;
  if (!iid && row.direction === 'in') iid = (await actions.logInteraction({ date: String(row.received || '').slice(0, 10), app_id: appId, type: 'email-reply', direction: 'in', summary: `E-mail from ${row.from_addr}: ${row.subject}`.slice(0, 300), origin: 'outlook' })).interaction_id;
  sqlite.prepare('UPDATE mail_index SET app_id = ?, match_reason = ?, interaction_id = ? WHERE message_id = ?').run(appId, 'assigned by Mohamed', iid, messageId);
  return { ok: true, interaction_id: iid };
}
