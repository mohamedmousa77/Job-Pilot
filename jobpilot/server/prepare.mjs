// "Prepare application" follow-through (Mohamed, 2026-12-08): after the click, the Application Manager prepares the
// application; JobPilot then takes Mohamed straight to it (documents, with the cover letter if the site asks for one).
// This module only observes: which run, finished or not, which application and documents exist. It never prepares.
import fs from 'node:fs';
import path from 'node:path';
import * as core from '../../tools/lib/review-core.mjs';
import { documents } from './data.mjs';
import { getMeta, setMeta } from './db.mjs';

const KEY = 'prepare_watch';
const LOG_RE = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})-prepare-applications\.log$/;
const NOT_STARTED_MS = 5 * 60000;     // no run log after 5 minutes = the task did not start
const GIVE_UP_MS = 3 * 3600000;

export function createPrepareWatch({ db, root, tracker, agents, notify, logger }) {
  const runsDir = path.join(root, 'logs', 'runs');
  const list = () => { try { return JSON.parse(getMeta(db, KEY) || '[]'); } catch { return []; } };
  const save = (l) => setMeta(db, KEY, JSON.stringify(l));

  // Run logs of prepare-applications that started at or after `since` (minute resolution in the file name).
  function runsSince(since) {
    if (!fs.existsSync(runsDir)) return [];
    const floor = since - 60000;
    return fs.readdirSync(runsDir).map(f => ({ f, m: f.match(LOG_RE) })).filter(x => x.m)
      .map(({ f, m }) => ({ file: path.join(runsDir, f), at: new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() }))
      .filter(x => x.at >= floor).sort((a, b) => a.at - b.at)
      .map(x => { const text = fs.readFileSync(x.file, 'utf8'); const end = text.match(/END exit=(-?\d+)/); return { ...x, finished: !!end, exit: end ? Number(end[1]) : null, skipped: /SKIP:/.test(text), pending: (text.match(/pending: (.*)/) || [])[1] || '', tail: text.split('\n').filter(Boolean).slice(-4).join(' ').slice(-400) }; });
  }

  // When Mohamed clicked "Prepare application": the watch entry, else his approval in the tracker (local time stamp).
  // Never "now": a page polling an old click must not see a preparation that "just started" forever (bug fixed 2026-12-08).
  function clickedAt(t, vid) {
    const w = list().find(x => x.vid === vid); if (w) return w.started;
    const ap = t.Approvals.filter(a => a.subject_id === vid && a.decision === 'approved').map(a => Date.parse(String(a.timestamp).replace(' ', 'T'))).filter(Number.isFinite).sort((a, b) => b - a)[0];
    return ap || 0;
  }
  function status(t, vid, started = null) {
    const v = core.find(t, 'Vacancies', vid);
    if (!v) return { state: 'unknown', vacancy_id: vid };
    if (started == null) started = clickedAt(t, vid);
    const w = list().find(x => x.vid === vid);
    const app = t.Applications.find(a => a.vacancy_id === vid);
    const docs = app ? documents(t, app.app_id) : null;
    const cover = docs?.docs.find(d => d.kind === 'cover-letter' && d.exists);
    const submission = docs?.docs.find(d => d.kind === 'submission' && d.exists);
    const base = { vacancy_id: vid, company: v.company, title: v.title, vacancy_status: v.status, app_id: app?.app_id || null, cover_letter: cover?.file || null, submission: submission?.file || null, since: started };
    const runs = runsSince(started);
    const mine = runs.find(r => r.pending.includes(vid));
    const running = runs.find(r => !r.finished);
    if (app && mine?.finished) return { ...base, state: 'ready', run_exit: mine.exit };
    if (app && !runs.length && submission) return { ...base, state: 'ready' };   // prepared earlier (or by a catch-up run)
    if (mine?.finished && !app) return { ...base, state: 'failed', error: v.status === 'Expired' ? 'The posting is closed (expired): no application was created.' : `The run ended without an application. ${mine.tail}` };
    if (mine || running) return { ...base, state: 'running', started_run: (mine || running).at };
    if (runs.some(r => r.finished) && !app) return { ...base, state: 'queued' };   // a run that started before this click ended: a new one is needed
    // The task could not even be started (e.g. not registered): say so at once, do not wait.
    if (w?.start_error) return { ...base, state: 'not_started', error: `The Application Manager could not start: ${w.start_error}` };
    if (Date.now() - started > NOT_STARTED_MS) return { ...base, state: 'not_started', error: 'The Application Manager did not start. Is the JobSearch-PrepareApplications task registered (scheduler\\register-tasks.ps1)?' };
    return { ...base, state: 'starting' };
  }

  function watch(vid, started, start_error = null) { const l = list().filter(x => x.vid !== vid); l.push({ vid, started, retries: 0, start_error }); save(l); }

  // Background: notify when ready/failed; start one more run if this vacancy missed a run already in progress.
  async function tick() {
    const l = list(); if (!l.some(x => !x.done)) return;
    const t = await tracker(); const keep = [];
    for (const w of l) {
      const s = status(t, w.vid, w.started);
      if (w.done) { if (Date.now() - w.started < 86400000) keep.push(w); continue; }
      if (s.state === 'ready') { keep.push({ ...w, done: true }); notify?.emit('app_awaiting', `prepare:${w.vid}:ready`, `Application prepared: ${s.app_id}`, `${s.company} · ${s.title}${s.cover_letter ? ' · cover letter ready' : ''}`, `/applications/${s.app_id}?tab=documents&open=cover-letter`); continue; }
      if (s.state === 'failed' || s.state === 'not_started') { keep.push({ ...w, done: true }); notify?.emit('agent_failure', `prepare:${w.vid}:${s.state}`, `Application NOT prepared: ${w.vid}`, s.error || '', `/discovery?id=${w.vid}`); continue; }
      if (s.state === 'queued' && w.retries < 1) { try { await agents.runNow('JobSearch-PrepareApplications'); keep.push({ ...w, started: Date.now(), retries: w.retries + 1 }); } catch (e) { logger?.error?.(e); keep.push({ ...w, start_error: e.message }); } continue; }
      if (Date.now() - w.started > GIVE_UP_MS) continue;
      keep.push(w);
    }
    save(keep);
  }
  return { status, watch, tick, list };
}
