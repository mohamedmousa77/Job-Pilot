// Indeed job-alert leads (Mohamed, 2026-12-13). JobPilot fills data/jobpilot/indeed-leads.json from the alert e-mails;
// the Job Researcher works the open ones and closes each.
//   node tools/indeed-leads.mjs list                  open leads (status new)
//   node tools/indeed-leads.mjs all                   every lead
//   node tools/indeed-leads.mjs recorded <key|jk> --vacancy V-0123
//   node tools/indeed-leads.mjs skipped  <key|jk> --note "expired / not a fit / duplicate of V-0101 ..."
import { readLeads, closeLead } from '../jobpilot/server/indeed.mjs';
const [cmd, key, ...rest] = process.argv.slice(2);
const opt = (n) => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] || '' : ''; };
try {
  if (cmd === 'list' || cmd === 'all') {
    const leads = readLeads().leads.filter(l => cmd === 'all' || l.status === 'new');
    console.log(JSON.stringify(leads, null, 2));
    console.error(`${leads.length} lead(s)`);
  } else if (cmd === 'recorded' || cmd === 'skipped') {
    console.log(JSON.stringify(closeLead(key, { status: cmd, vacancy_id: opt('vacancy'), note: opt('note') }), null, 2));
  } else { console.error('usage: list | all | recorded <key> --vacancy V-xxxx | skipped <key> --note "..."'); process.exit(2); }
} catch (e) { console.error(e.message); process.exit(1); }
