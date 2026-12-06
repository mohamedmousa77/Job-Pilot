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
  if (command === 'list') return { ok: true, items: s.inbox };
  if (command === 'inbox-filter') return { ok: true, moved: [] };
  return { ok: false, error: 'unsupported', message: command };
}
