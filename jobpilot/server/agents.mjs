// Agents and scheduled tasks: read from the EXISTING infrastructure (.claude/agents, Task Scheduler \JobSearch\,
// logs/runs, the tracker Tasks sheet, Herdr "hc", Claude Code transcripts). Nothing here changes an agent.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const run = (file, args, opts = {}) => new Promise((resolve) => execFile(file, args, { windowsHide: true, timeout: 60000, maxBuffer: 10 * 1024 * 1024, ...opts }, (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') })));
const ps = (script) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);

export const TASKS = {
  'JobSearch-DailyDiscovery': { task: 'daily-discovery', agents: ['orchestrator', 'job-researcher', 'career-analyst', 'tracker-analyst'], ai: true },
  'JobSearch-DailyFollowUp': { task: 'daily-followup', agents: ['orchestrator', 'hr-followup', 'tracker-analyst'], ai: true },
  'JobSearch-PrepareApplications': { task: 'prepare-applications', agents: ['orchestrator', 'application-manager'], ai: true },
  'JobSearch-WeeklyReport': { task: 'weekly-report', agents: ['orchestrator', 'tracker-analyst'], ai: true },
  'JobSearch-NightlyBackup': { task: 'nightly-backup', agents: [], ai: false },
};
const RESULT = { 0: 'success', 267009: 'running', 267011: 'never run', 267014: 'terminated', 2147750687: 'already running', 2147942402: 'file not found', 1: 'failed' };

export function createAgents({ root, tracker }) {
  const agentsDir = path.join(root, '.claude', 'agents');
  const runsDir = path.join(root, 'logs', 'runs');
  let taskCache = { at: 0, data: null };

  function listAgents() {
    const out = [{ name: 'orchestrator', description: 'Job Search Orchestrator (CLAUDE.md): coordinates the five agents, runs the conversational review.', tools: 'Agent, tracker CLI, Read, Web', file: 'CLAUDE.md', herdr_template: 'jobsearch' }];
    for (const f of fs.readdirSync(agentsDir).filter(f => f.endsWith('.md')).sort()) {
      const raw = fs.readFileSync(path.join(agentsDir, f), 'utf8');
      const fm = (raw.match(/^---\r?\n([\s\S]*?)\r?\n---/) || [])[1] || '';
      const get = (k) => ((fm.match(new RegExp(`^${k}:\\s*(.*)$`, 'm')) || [])[1] || '').trim();
      out.push({ name: get('name') || f.replace(/\.md$/, ''), description: get('description').replace(/^["']|["']$/g, ''), tools: get('tools'), model: get('model') || null, file: `.claude/agents/${f}`, herdr_template: `jobsearch-${f.replace(/\.md$/, '')}` });
    }
    return out;
  }

  async function scheduledTasks(force = false) {
    if (!force && taskCache.data && Date.now() - taskCache.at < 30000) return taskCache.data;
    const r = await ps("Get-ScheduledTask -TaskPath '\\JobSearch\\' | ForEach-Object { $i = $_ | Get-ScheduledTaskInfo; [pscustomobject]@{ name = $_.TaskName; state = [string]$_.State; description = $_.Description; last_run = if ($i.LastRunTime.Year -gt 2000) { $i.LastRunTime.ToString('s') } else { $null }; last_result = $i.LastTaskResult; next_run = if ($i.NextRunTime) { $i.NextRunTime.ToString('s') } else { $null }; triggers = @($_.Triggers | ForEach-Object { [string]$_.StartBoundary }) } } | ConvertTo-Json -Depth 4");
    let list = []; try { list = JSON.parse(r.stdout || '[]'); if (!Array.isArray(list)) list = [list]; } catch { list = []; }
    const data = list.map(t => ({ ...t, ...(TASKS[t.name] || {}), last_result_text: RESULT[t.last_result] || (t.last_result ? `code ${t.last_result}` : null), managed_by_jobpilot: t.name === 'JobSearch-JobPilot' }));
    taskCache = { at: Date.now(), data };
    return data;
  }

  async function runNow(name) {
    if (!TASKS[name]) throw Object.assign(new Error('Unknown task'), { status: 400 });
    const r = await ps(`Start-ScheduledTask -TaskPath '\\JobSearch\\' -TaskName '${name}'; 'ok'`);
    taskCache.at = 0;
    if (r.code !== 0 || !/ok/.test(r.stdout)) throw Object.assign(new Error(`Task Scheduler refused: ${r.stderr.split('\n')[0]}`), { status: 502 });
    return { ok: true, started: new Date().toISOString(), note: name === 'JobSearch-DailyDiscovery' ? 'If a discovery run finished less than 3 hours ago, this run skips itself (catch-up guard).' : null };
  }

  // logs/runs/<yyyy-MM-dd_HHmm>-<task>.log written by scheduler/run-task.ps1
  function runs(limit = 60) {
    if (!fs.existsSync(runsDir)) return [];
    const files = fs.readdirSync(runsDir).filter(f => /^\d{4}-\d{2}-\d{2}_\d{4}-[a-z-]+\.log$/.test(f)).sort().reverse().slice(0, limit);
    return files.map(f => {
      const full = path.join(runsDir, f); const st = fs.statSync(full);
      const txt = fs.readFileSync(full, 'utf8');
      const m = f.match(/^(\d{4}-\d{2}-\d{2})_(\d{2})(\d{2})-([a-z-]+)\.log$/);
      const end = txt.match(/END exit=(-?\d+)/);
      const skip = /SKIP:/.test(txt);
      const status = skip ? 'skipped' : end ? (end[1] === '0' ? 'success' : 'failed') : (Date.now() - st.mtimeMs < 2.5 * 3600000 ? 'running' : 'interrupted');
      const tail = txt.trim().split(/\r?\n/).slice(-8).join('\n');
      return { file: f, task: m[4], started: `${m[1]}T${m[2]}:${m[3]}:00`, finished: end ? st.mtime.toISOString() : null, status, exit: end ? Number(end[1]) : null, tail: tail.slice(-1500) };
    });
  }
  function runLog(file) {
    if (!/^[\w.-]+\.(log|md|json)$/.test(file)) throw Object.assign(new Error('bad file'), { status: 400 });
    const full = path.join(runsDir, file);
    if (!fs.existsSync(full)) throw Object.assign(new Error('not found'), { status: 404 });
    const txt = fs.readFileSync(full, 'utf8'); return { file, text: txt.length > 200000 ? txt.slice(-200000) : txt };
  }
  function summaries(limit = 20) {
    if (!fs.existsSync(runsDir)) return [];
    return fs.readdirSync(runsDir).filter(f => /^summary-.*\.md$/.test(f)).sort().reverse().slice(0, limit);
  }

  async function herdr() {
    const r = await run('hc', ['ls', '--all']);
    try { const j = JSON.parse(r.stdout); return { available: true, terminals: (j.terminals || []).filter(t => /JobSearch/i.test(t.cwd || '')) }; }
    catch { return { available: false, terminals: [], error: (r.stderr || 'hc not available').split('\n')[0] }; }
  }
  async function openInHerdr(template) {
    if (!/^jobsearch(-[a-z-]+)?$/.test(template)) throw Object.assign(new Error('bad template'), { status: 400 });
    const r = await run('hc', ['run', template, '--bg', '--cwd', root]);
    if (r.code !== 0) throw Object.assign(new Error((r.stderr || r.stdout).split('\n')[0] || 'hc failed'), { status: 502 });
    return { ok: true, output: r.stdout.trim().slice(0, 300) };
  }

  // Claude usage (tokens) of scheduled/headless runs in this folder, from Claude Code's own transcripts.
  let usageCache = { key: '', data: null };
  function usage(days = 30) {
    const dir = path.join(os.homedir(), '.claude', 'projects', root.replace(/[:\\/]/g, '-'));
    if (!fs.existsSync(dir)) return { available: false, sessions: [] };
    const files = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.jsonl')) files.push(p); } };
    walk(dir);
    const since = Date.now() - days * 86400000;
    const recent = files.map(f => ({ f, st: fs.statSync(f) })).filter(x => x.st.mtimeMs >= since);
    const key = recent.map(x => `${x.f}:${x.st.mtimeMs}`).join('|');
    if (usageCache.key === key) return usageCache.data;
    const sessions = new Map();
    for (const { f } of recent) {
      const rel = path.relative(dir, f); const sid = rel.split(path.sep)[0].replace(/\.jsonl$/, '');
      const s = sessions.get(sid) || { session: sid, first: null, last: null, input: 0, output: 0, cache_read: 0, cache_write: 0, messages: 0, subagent_files: 0 };
      if (rel.includes(path.sep)) s.subagent_files++;
      const seen = new Set();
      for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
        if (!line.includes('"usage"')) { const ts = (line.match(/"timestamp":"([^"]+)"/) || [])[1]; if (ts) { if (!s.first || ts < s.first) s.first = ts; if (!s.last || ts > s.last) s.last = ts; } continue; }
        let j; try { j = JSON.parse(line); } catch { continue; }
        const u = j.message?.usage; const id = j.message?.id; if (!u || (id && seen.has(id))) continue; if (id) seen.add(id);
        s.input += u.input_tokens || 0; s.output += u.output_tokens || 0; s.cache_read += u.cache_read_input_tokens || 0; s.cache_write += u.cache_creation_input_tokens || 0; s.messages++;
        if (j.timestamp) { if (!s.first || j.timestamp < s.first) s.first = j.timestamp; if (!s.last || j.timestamp > s.last) s.last = j.timestamp; }
      }
      sessions.set(sid, s);
    }
    const list = [...sessions.values()].filter(s => s.messages).sort((a, b) => String(b.first).localeCompare(String(a.first)));
    const tot = list.reduce((a, s) => ({ input: a.input + s.input, output: a.output + s.output, cache_read: a.cache_read + s.cache_read, cache_write: a.cache_write + s.cache_write }), { input: 0, output: 0, cache_read: 0, cache_write: 0 });
    const data = { available: true, days, source: 'Claude Code transcripts of sessions run in the JobSearch folder (scheduled runs, chats, Herdr sessions). Token counts as reported by Claude; no cost estimate is invented.', totals: tot, sessions: list.slice(0, 100) };
    usageCache = { key, data };
    return data;
  }

  // Per-agent view: current claim, recent tasks (tracker Tasks sheet), schedule.
  async function overview() {
    const db = await tracker();
    const tasks = await scheduledTasks();
    const rs = runs(30);
    const hd = await herdr();
    return listAgents().map(a => {
      const mine = db.Tasks.filter(t => t.agent === a.name).sort((x, y) => String(y.claimed_at).localeCompare(String(x.claimed_at)));
      const claimed = mine.filter(t => t.status === 'claimed');
      const sched = tasks.filter(t => (t.agents || []).includes(a.name));
      const runningTask = sched.find(t => t.state === 'Running');
      const failed = mine.filter(t => t.status === 'failed').slice(0, 5);
      const nexts = sched.map(t => t.next_run).filter(Boolean).sort();
      const live = hd.terminals.filter(t => t.state === 'live' && (a.name === 'orchestrator' ? true : false));
      return {
        ...a,
        status: runningTask ? 'running' : claimed.length ? 'working' : 'idle',
        current: claimed[0] || null,
        running_task: runningTask?.name || null,
        next_run: nexts[0] || null,
        schedules: sched.map(t => ({ name: t.name, next_run: t.next_run, last_run: t.last_run, last_result: t.last_result_text })),
        history: mine.slice(0, 15),
        errors: failed,
        last_run: rs.find(r => sched.some(t => t.task === r.task)) || null,
        herdr_live: live.length,
      };
    });
  }

  return { listAgents, scheduledTasks, runNow, runs, runLog, summaries, herdr, openInHerdr, usage, overview };
}
