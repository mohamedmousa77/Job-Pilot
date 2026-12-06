// Application channels and what JobPilot may do on each (checked 2026-12-06).
// automation: 'supported'  = JobPilot executes after Mohamed's Approve & Execute;
//             'manual'     = JobPilot prepares and opens the page; Mohamed submits and records it ("I submitted it");
// Every 'manual' entry says WHY. Nothing here is a guess presented as fact: unknown portals are 'manual' (no adapter).
import fs from 'node:fs';
import { resolvePath } from '../../tools/lib/store.mjs';

export const PLATFORMS = [
  { id: 'email', name: 'E-mail (Gmail via classic Outlook)', match: null, automation: 'supported', reason: 'Sent through your own Outlook/Gmail account after Approve & Execute; confirmed in [Gmail]/Sent Mail.' },
  { id: 'iprogrammatori', name: 'iProgrammatori', match: /(^|\.)iprogrammatori\.it$/i, automation: 'manual', reason: 'Termini e Condizioni §4.1: "Non è permesso l\'utilizzo di tool automatici / bot che compiono operazioni al posto dell\'Utente umano." Login with your iProgrammatori account is also required.' },
  { id: 'linkedin', name: 'LinkedIn', match: /(^|\.)linkedin\.com$/i, automation: 'manual', reason: 'LinkedIn\'s User Agreement prohibits bots and other automated methods to access the services or perform actions.' },
  { id: 'indeed', name: 'Indeed', match: /(^|\.)indeed\.(com|it)$/i, automation: 'manual', reason: 'Indeed\'s terms prohibit automated access (bots, scripts) and the site uses bot challenges.' },
  { id: 'infojobs', name: 'InfoJobs', match: /(^|\.)infojobs\.it$/i, automation: 'manual', reason: 'No JobPilot adapter: the application form has not been mapped and its terms on automation were not verified.' },
  { id: 'company-site', name: 'Company career sites / ATS (Workday, Greenhouse, Lever, SmartRecruiters, …)', match: null, automation: 'manual', reason: 'No adapter for these forms yet; each one needs a mapped, tested form before JobPilot may submit on it.' },
  { id: 'jobpilot-test-portal', name: 'JobPilot test portal (local test environment)', match: /^127\.0\.0\.1$/, path: /^\/test-portal\//, automation: 'supported', test: true, reason: 'Local test form used to prove the browser execution path end to end. Not a real employer.' },
];

export function platformFor(url) {
  let u; try { u = new URL(url); } catch { return { ...PLATFORMS.find(p => p.id === 'company-site') }; }
  for (const p of PLATFORMS) {
    if (!p.match || !p.match.test(u.hostname)) continue;
    if (p.path && !p.path.test(u.pathname)) continue;
    if (p.test && process.env.JOBPILOT_TEST_PORTAL !== '1') continue;
    return p;
  }
  return PLATFORMS.find(p => p.id === 'company-site');
}

// Form adapters for 'supported' portals. Each field takes ONLY approved content: a missing answer stops the run.
export const ADAPTERS = {
  'jobpilot-test-portal': {
    loggedOut: '#login-required',
    fields: [
      { selector: '#full_name', answer: ['Nome e cognome', 'Full name'] },
      { selector: '#email', answer: ['Email'] },
      { selector: '#phone', answer: ['Telefono', 'Phone'] },
      { selector: '#cover_letter', source: 'letter' },
      { selector: '#start_date', answer: ['Data di inizio disponibilità', 'Start date'], optional: true },
    ],
    file: { selector: '#cv', source: 'cv' },
    declarations: [{ id: 'privacy', selector: '#privacy', label: 'Privacy notice / consent to the processing of personal data (GDPR) for this application' }],
    submit: '#submit',
    confirmation: { selector: '#receipt', pattern: /TP-\d+/ },
  },
};

// answers.md table -> { field: answer } (rows still holding a placeholder are reported as missing, never sent)
export function parseAnswers(file) {
  const out = { answers: {}, missing: [] };
  if (!file || !fs.existsSync(resolvePath(file))) return out;
  for (const line of fs.readFileSync(resolvePath(file), 'utf8').split(/\r?\n/)) {
    const cells = line.split('|').map(s => s.trim());
    if (cells.length < 4 || /^-+$/.test(cells[1]) || /^field$/i.test(cells[1])) continue;
    const [, field, answer] = cells;
    if (!field) continue;
    if (/\[(DA COMPLETARE|TO COMPLETE|TODO)/i.test(answer) || !answer) out.missing.push(field); else out.answers[field] = answer;
  }
  return out;
}
