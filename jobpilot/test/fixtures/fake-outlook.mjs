// Fake Outlook bridge for automated tests (the real one is tested with Mohamed's own address, see docs).
// State file (JOBPILOT_FAKE_OUTLOOK_STATE): { mode: 'ok'|'fail'|'never-confirm', sent: [], inbox: [] }
import fs from 'node:fs';
const file = () => process.env.JOBPILOT_FAKE_OUTLOOK_STATE;
const read = () => JSON.parse(fs.readFileSync(file(), 'utf8'));
const write = (s) => fs.writeFileSync(file(), JSON.stringify(s));
export default async function bridge(command, input) {
  const s = read();
  if (command === 'status') return { ok: true, running: true, account: 'me@example.test', account_type: 'IMAP', job_root: true, subfolders: [] };
  if (command === 'send') {
    if (s.mode === 'fail') return { ok: false, error: 'send_failed', message: 'Outlook refused to send: offline (fake)' };
    s.sent.push({ ...input, queued_at: new Date().toISOString() }); write(s);
    return { ok: true, queued_at: new Date(Date.now() - 1000).toISOString(), account: 'me@example.test' };
  }
  if (command === 'confirm-sent') {
    if (s.mode === 'never-confirm') return { ok: true, confirmed: false };
    const m = s.sent.find(x => x.subject === input.subject && x.jobpilot_id === input.jobpilot_id);
    return m ? { ok: true, confirmed: true, sent_on: new Date().toISOString().slice(0, 19), message_id: `<${m.jobpilot_id}@fake>`, to: m.to, subject: m.subject, folder: '\\me\[Gmail]\Posta inviata', copied_to_sent_applications: true } : { ok: true, confirmed: false };
  }
  if (command === 'withdraw-outbox') {
    // 'never-confirm' = the message is still in the Outbox (removable); otherwise it is in Sent Mail
    const i = s.sent.findIndex(x => x.jobpilot_id === input.jobpilot_id);
    if (i < 0) return { ok: true, removed: false, in_sent: false, in_outbox: false };
    if (s.mode !== 'never-confirm') return { ok: true, removed: false, in_sent: true, sent_on: new Date().toISOString().slice(0, 19) };
    s.sent.splice(i, 1); s.withdrawn = [...(s.withdrawn || []), input.jobpilot_id]; write(s);
    return { ok: true, removed: true, in_sent: false, created: new Date().toISOString().slice(0, 19) };
  }
  if (command === 'list') return { ok: true, items: s.inbox };
  if (command === 'inbox-filter') {
    // Simulates Outlook's filter on s.mainInbox (Mohamed's normal Inbox): sender, reply subject, company + application word, company domain.
    const low = (x) => String(x || '').toLowerCase();
    const hit = (m) => (input.senders || []).some(a => low(a) === low(m.from)) || (input.subjects || []).some(x => low(m.subject).includes(low(x)))
      || ((input.companies || []).some(c => low(m.subject).includes(low(c))) && (input.confirmation_words || []).some(w => low(m.subject).includes(low(w))))
      || (input.domains || []).some(d => low(m.from).endsWith('@' + low(d)));
    const moved = (s.mainInbox || []).filter(hit).map(m => ({ ...m, folder: 'Employer Replies' }));
    s.mainInbox = (s.mainInbox || []).filter(m => !hit(m)); s.lastFilter = input; write(s);
    return { ok: true, moved };
  }
  return { ok: false, error: 'unsupported', message: command };
}
