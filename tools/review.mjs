#!/usr/bin/env node
// Interactive review screen for Mohamed (run it in a Herdr/terminal tab):
//   node tools/review.mjs                 everything waiting (shortlist, applications, emails)
//   node tools/review.mjs emails|applications|vacancies
//   node tools/review.mjs D-0010          one item
//   node tools/review.mjs dashboard       print the dashboard only
// It records decisions ONLY from a real keyboard (never from agents or scheduled runs).
// Nothing is ever sent: after approving, YOU send/submit, then press [s] to record it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawnSync } from 'node:child_process';
import { ROOT, TRACKER, load, transact, resolvePath, readDraft, localStamp } from './lib/store.mjs';
import { card, queue, decide, reviseDraft, markSent, markSubmitted, dashboard, find, waitingForMohamed, noRecipient } from './lib/review-core.mjs';

const arg = process.argv[2] || 'all';
const C = { b: (s) => `\x1b[1m${s}\x1b[0m`, d: (s) => `\x1b[2m${s}\x1b[0m`, g: (s) => `\x1b[32m${s}\x1b[0m`, r: (s) => `\x1b[31m${s}\x1b[0m`, y: (s) => `\x1b[33m${s}\x1b[0m`, c: (s) => `\x1b[36m${s}\x1b[0m` };

if (arg === 'dashboard') { const db = await load(); console.log(dashboard(db).md); process.exit(0); }
// Self-test only: simulated keyboard allowed when the tracker is a temporary copy (never the real tracker).
const selfTest = process.env.JOBSEARCH_REVIEW_SELFTEST === '1' && path.resolve(TRACKER) !== path.resolve(ROOT, 'data', 'JobSearch_Tracker.xlsx');
if ((!process.stdin.isTTY && !selfTest) || process.env.JOBSEARCH_UNATTENDED === '1') {
  console.error('The review screen needs a real keyboard (interactive terminal). Agents and scheduled runs cannot use it.');
  process.exit(2);
}
const rl = readline.createInterface({ input: process.stdin, terminal: false });
const lines = []; const waiters = []; let closed = false;
rl.on('line', (l) => (waiters.length ? waiters.shift()(l) : lines.push(l)));
rl.on('close', () => { closed = true; while (waiters.length) waiters.shift()('q'); });
// Safe default when input ends: "q" (quit) never approves anything.
const ask = (q) => { process.stdout.write(q); if (lines.length) return Promise.resolve(lines.shift().trim()); if (closed) return Promise.resolve('q'); return new Promise((res) => waiters.push((l) => res(String(l).trim()))); };
const via = 'review-screen';
const stamp = () => localStamp();

async function run(fn) {
  try { const r = await transact(fn); return r; } catch (e) { console.log(C.r(`\n✗ ${e.message}\n`)); return null; }
}
function copy(text) {
  const tmp = path.join(os.tmpdir(), `jobsearch-clip-${process.pid}.txt`);
  fs.writeFileSync(tmp, text, 'utf8');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `Get-Content -Raw -Encoding UTF8 '${tmp}' | Set-Clipboard`], { stdio: 'ignore' });
  fs.rmSync(tmp, { force: true });
  return r.status === 0;
}
const openUrl = (u) => spawnSync('cmd.exe', ['/c', 'start', '', u], { stdio: 'ignore' });
const emailOf = (to) => (String(to || '').match(/[\w.+-]+@[\w-]+\.[\w.-]+/) || [])[0];
const linkOf = (to) => (String(to || '').match(/https?:\/\/\S+/) || [])[0];

function ownerAgent(db, id) {
  const d = find(db, 'Outbox', id);
  if (!d) return 'application-manager';
  return ['cover-letter', 'application-email'].includes(d.kind) ? 'application-manager' : 'hr-followup';
}

// AI edit: the owning specialist rewrites ONLY this file following Mohamed's instruction; Mohamed then keeps or reverts.
async function aiEdit(draftId, file, instruction) {
  const db = await load(); const agent = ownerAgent(db, draftId);
  const abs = resolvePath(file); const before = fs.readFileSync(abs, 'utf8');
  const prompt = [
    `Mohamed reviewed draft ${draftId} and asked for this change: "${instruction}".`,
    `Edit ONLY the file ${file} (keep the header between the --- lines; change the header "subject:" only if asked).`,
    'Follow docs/PROTOCOL.md and use only facts from profile/candidate-profile.md and profile/originals/. Never invent facts.',
    'Do not run tracker commands, do not touch any other file, do not send anything. Reply with one line describing the change.',
  ].join('\n');
  console.log(C.d(`\n… ${agent} is editing ${file} (this can take a minute)`));
  const r = spawnSync('claude', ['-p', '--agent', agent, '--permission-mode', 'dontAsk', '--allowedTools', 'Read', `Edit(./${file})`, 'Glob', 'Grep', '--output-format', 'text'], { cwd: ROOT, input: prompt, encoding: 'utf8', timeout: 600000 });
  const after = fs.readFileSync(abs, 'utf8');
  if (after === before) { console.log(C.y(`No change made. ${(r.stdout || r.stderr || '').trim().slice(0, 400)}`)); return false; }
  console.log(C.b('\n── NEW VERSION ──')); console.log(readDraft(file).body); console.log(C.d(`\n${(r.stdout || '').trim().slice(0, 300)}`));
  const keep = (await ask('Keep this version? [y = keep / n = revert] ')).toLowerCase();
  if (keep !== 'y') { fs.writeFileSync(abs, before); console.log(C.y('Reverted.')); return false; }
  await run(db => reviseDraft(db, { id: draftId, reason: `AI edit by ${agent}: ${instruction}`, by: agent, via, requested_by: 'Mohamed' }));
  return true;
}

async function manualEdit(draftId, file) {
  const before = readDraft(file).hash;
  console.log(C.d(`Opening ${file} in Notepad. Save and close Notepad to continue.`));
  spawnSync('notepad.exe', [resolvePath(file)], { stdio: 'ignore' });
  if (readDraft(file).hash === before) { console.log(C.y('No changes saved.')); return false; }
  const r = await run(db => reviseDraft(db, { id: draftId, reason: 'edited by Mohamed in Notepad', by: 'Mohamed', via }));
  if (r) console.log(C.g(`✓ Saved as version ${r.version}. It needs your approval again.`));
  return !!r;
}

async function reviewItem(id) {
  for (;;) {
    const db = await load();
    let c; try { c = card(db, id); } catch (e) { console.log(C.r(e.message)); return 'next'; }
    const isApp = c.type === 'application', isEmail = c.type === 'email', isVac = c.type === 'vacancy';
    const appId = isApp ? (c.id.startsWith('A-') ? c.id : find(db, 'Outbox', c.id)?.app_id) : null;
    const rec = isApp ? find(db, 'Applications', appId) : isEmail ? find(db, 'Outbox', id) : find(db, 'Vacancies', id);
    console.log('\n' + '═'.repeat(78)); console.log(c.text.replace(/^(APPLICATION|EMAIL|VACANCY)(.*)$/m, (m, a, b) => C.b(C.c(a + b))).replace(/^⚠.*$/gm, (m) => C.y(m))); console.log('═'.repeat(78));
    const approved = rec && rec.status === 'Approved';
    const keys = isVac ? '[a] approve: prepare an application  [r] reject  [o] open posting  [n] next  [q] quit'
      : approved ? `[s] I ${isApp ? 'submitted' : 'sent'} it: record it  [c] copy text  [o] open ${isApp ? 'posting' : 'recipient'}  [e] edit (needs re-approval)  [n] next  [q] quit`
        : '[a] approve  [r] reject  [e] edit in Notepad  [i] AI edit (give an instruction)  [c] copy text  [o] open link  [n] next  [q] quit';
    const k = (await ask(`${keys}\n> `)).toLowerCase();
    if (k === 'q') return 'quit';
    if (k === 'n' || k === '') return 'next';
    if (k === 'o') { const u = isEmail ? (linkOf(c.to) || (emailOf(c.to) ? `mailto:${emailOf(c.to)}?subject=${encodeURIComponent(c.subject || '')}&body=${encodeURIComponent(c.body || '')}` : '')) : c.url; if (u) { openUrl(u); console.log(C.d(`Opened ${u.slice(0, 90)}`)); } else console.log(C.y('No link or recipient address on this item.')); continue; }
    if (k === 'c') { const text = isEmail && !/LinkedIn/i.test(c.channel || '') ? `Oggetto: ${c.subject}\n\n${c.body}` : (c.body || ''); console.log(copy(text) ? C.g('✓ Copied to the clipboard.') : C.r('Copy failed.')); continue; }
    if (k === 'e' && !isVac) { await manualEdit(isApp ? c.draft_id : id, c.file); continue; }
    if (k === 'i' && !isVac && !approved) { const ins = await ask('What should change? '); if (ins) await aiEdit(isApp ? c.draft_id : id, c.file, ins); continue; }
    if (k === 'a' && !approved) {
      if (isEmail && noRecipient(rec)) console.log(C.y('Note: no recipient is known for this message. Approving it only records that the text is OK.'));
      const yes = (await ask(C.b(`Approve ${isApp ? appId + ' (CV + cover letter as shown)' : id}? Type "yes": `))).toLowerCase();
      if (yes !== 'yes') { console.log(C.d('Not approved.')); continue; }
      const r = await run(db => decide(db, { id: isApp ? appId : id, decision: 'approved', instruction: `Mohamed approved in the review screen (${stamp()})`, via }));
      if (r) console.log(C.g(`✓ Approved (${r.approval_id}). ${isVac ? 'application-manager will prepare the application.' : `Nothing was sent. ${isApp ? 'Submit it yourself, then press [s].' : 'Send it yourself, then press [s].'}`}`));
      if (r && !isVac) continue; return 'next';
    }
    if (k === 'r' && !approved) {
      const reason = await ask('Reason (short, it helps the agents learn): ');
      const r = await run(db => decide(db, { id: isApp ? appId : id, decision: 'rejected', instruction: `Mohamed rejected in the review screen (${stamp()})`, via, reason }));
      if (r) console.log(C.r(`✗ Rejected (${r.approval_id}).`)); return 'next';
    }
    if (k === 's' && approved) {
      const date = (await ask(`Date ${isApp ? 'submitted' : 'sent'} [Enter = today]: `)) || undefined;
      const yes = (await ask(`Confirm that YOU ${isApp ? 'submitted the application' : 'sent the message'}? Type "yes": `)).toLowerCase();
      if (yes !== 'yes') continue;
      const r = await run(db => (isApp ? markSubmitted(db, { id: appId, date, via, instruction: `Mohamed confirmed in the review screen (${stamp()})` }) : markSent(db, { id, date, via, instruction: `Mohamed confirmed in the review screen (${stamp()})` })));
      if (r) { console.log(C.g('✓ Recorded.')); return 'next'; }
      continue;
    }
    console.log(C.d('Unknown key.'));
  }
}

const db0 = await load();
const d = dashboard(db0);
console.log(C.b('\nJOB SEARCH REVIEW') + C.d(`  ${localStamp()}`));
const n = d.counts;
console.log(`Shortlist ${n.shortlist_open} · applications to approve ${n.applications_awaiting} · emails to approve ${n.emails_awaiting} · approved, for you to send/submit ${n.to_send + n.to_submit} · follow-ups due ${n.due} · live processes ${n.live_processes}`);
let items;
if (/^[ADV]-\d{4}$/.test(arg)) items = [{ id: arg }];
else {
  const w = waitingForMohamed(db0);
  const pending = [...w.approved_applications_to_submit.map(x => ({ id: x.id })), ...w.approved_emails_to_send.map(x => ({ id: x.id }))];
  items = [...(['all', 'applications', 'emails'].includes(arg) ? pending.filter(p => arg === 'all' || (arg === 'applications') === p.id.startsWith('A-')) : []), ...queue(db0, arg)];
  // emails with a known recipient first
  items.sort((a, b) => (a.id.startsWith('D-') && b.id.startsWith('D-') ? Number(noRecipient(find(db0, 'Outbox', a.id))) - Number(noRecipient(find(db0, 'Outbox', b.id))) : 0));
}
if (!items.length) console.log(C.g('\nNothing waiting for review.'));
for (let i = 0; i < items.length; i++) {
  console.log(C.d(`\nItem ${i + 1} of ${items.length}`));
  if ((await reviewItem(items[i].id)) === 'quit') break;
}
rl.close();
console.log(C.d('\nAll decisions are recorded in the tracker (Approvals + Review_History). Run "node tools/tracker.mjs history" to see them.'));
