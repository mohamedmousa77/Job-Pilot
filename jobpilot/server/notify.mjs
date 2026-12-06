// In-app and Windows notifications. Each notification has a unique key, so the same event is never notified twice.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getSettings } from './db.mjs';

const TOAST = `param([string]$t, [string]$x)
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$n = $xml.GetElementsByTagName('text'); $n.Item(0).InnerText = $t; $n.Item(1).InnerText = $x
$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($xml))`;

export function createNotifier({ db, cfg, logger }) {
  const toastFile = path.join(cfg.dataDir, 'toast.ps1');
  if (!fs.existsSync(toastFile) || fs.readFileSync(toastFile, 'utf8') !== TOAST) fs.writeFileSync(toastFile, TOAST);
  function toast(title, text) {
    if (cfg.noToasts || process.env.JOBPILOT_NO_TOASTS === '1') return;
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', toastFile, '-t', `JobPilot: ${title}`.slice(0, 120), '-x', String(text || '').slice(0, 240)], { windowsHide: true }, (e) => { if (e) logger?.error?.(e); });
  }
  function emit(type, key, title, text = '', link = null, { silent = false } = {}) {
    if (silent) { db.prepare('INSERT OR IGNORE INTO notifications (key, type, title, text, link, at, read, toasted) VALUES (?,?,?,?,?,?,1,0)').run(key, type, title, text, link, Date.now()); return false; }
    const prefs = getSettings(db).notifications[type] || { inapp: true, windows: true };
    if (!prefs.inapp && !prefs.windows) return false;
    const r = db.prepare('INSERT OR IGNORE INTO notifications (key, type, title, text, link, at, read) VALUES (?,?,?,?,?,?,?)').run(key, type, title, text, link, Date.now(), prefs.inapp ? 0 : 1);
    if (!r.changes) return false;
    if (prefs.windows) { toast(title, text); db.prepare('UPDATE notifications SET toasted = 1 WHERE key = ?').run(key); }
    return true;
  }
  const list = (limit = 100) => db.prepare('SELECT * FROM notifications WHERE read IN (0,1) ORDER BY id DESC LIMIT ?').all(limit);
  const unread = () => db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE read = 0').get().n;
  const markRead = (id) => (id === 'all' ? db.prepare('UPDATE notifications SET read = 1').run() : db.prepare('UPDATE notifications SET read = 1 WHERE id = ?').run(Number(id)));
  return { emit, toast, list, unread, markRead };
}

// Periodic scan: turns real tracker / system state into notifications (deduplicated by key).
export async function scan({ db, notify: n, tracker, agents, diskStatus, root }) {
  // First scan ever: everything that already exists is recorded as read, without toasts (no flood of old items).
  const baseline = !db.prepare("SELECT value FROM meta WHERE key = 'notify_baseline'").get();
  const notify = baseline ? { emit: (a, b, c, d, e) => n.emit(a, b, c, d, e, { silent: true }) } : n;
  const t = await tracker();
  const s = getSettings(db);
  const minFit = Number(s.general.min_fit_notify || 70);
  for (const v of t.Vacancies.filter(v => ['Verified', 'Shortlisted'].includes(v.status) && v.verification === 'Verified' && !v.user_decision && Number(v.fit_score) >= minFit))
    notify.emit('new_vacancy', `vac:${v.vacancy_id}`, `New match: ${v.company}`, `${v.title} · fit ${v.fit_score}`, `/discovery/${v.vacancy_id}`);
  for (const a of t.Applications.filter(a => a.status === 'Awaiting approval'))
    notify.emit('app_awaiting', `appwait:${a.app_id}:${a.status_date}`, `Application awaiting approval: ${a.company}`, `${a.app_id} · ${a.title}`, `/applications/${a.app_id}`);
  for (const d of t.Outbox.filter(d => d.status === 'Awaiting approval' && !['cover-letter', 'application-email'].includes(d.kind)))
    notify.emit('email_awaiting', `mailwait:${d.draft_id}:v${d.version}`, `E-mail awaiting approval (${d.kind})`, `${d.draft_id} → ${d.to || '?'}: ${d.subject || ''}`, `/emails/${d.draft_id}`);
  for (const tk of t.Tasks.filter(x => x.status === 'failed'))
    notify.emit('agent_failure', `task:${tk.task_id}`, `Agent task failed: ${tk.agent}`, `${tk.type} ${tk.subject_id}: ${tk.result || ''}`.slice(0, 200), '/agents');
  for (const r of agents.runs(20)) {
    if (r.status === 'failed' && r.task !== 'nightly-backup') notify.emit('agent_failure', `run:${r.file}`, `Scheduled run failed: ${r.task}`, `exit ${r.exit} · ${r.file}`, '/agents');
    if (r.task === 'nightly-backup' && r.status === 'failed') notify.emit('backup_failure', `run:${r.file}`, 'Backup FAILED', r.file, '/settings/backups');
  }
  const disk = diskStatus(root);
  if (disk.low) notify.emit('low_disk', `disk:${new Date().toISOString().slice(0, 10)}`, 'Low disk space', disk.warning, '/settings/backups');
  // interview reminders (24 h and 1 h before)
  const now = Date.now();
  for (const iv of db.prepare("SELECT * FROM interviews WHERE status = 'scheduled'").all()) {
    const at = Date.parse(iv.starts_at); if (!Number.isFinite(at)) continue;
    const left = at - now;
    if (left > 0 && left <= 24 * 3600000 && !iv.reminded_24h) { notify.emit('interview', `iv:${iv.id}:24h:${iv.starts_at}`, `Interview tomorrow: ${iv.app_id}`, `${new Date(at).toLocaleString('it-IT', { timeZone: iv.tz })} (${iv.type}, round ${iv.round})`, `/applications/${iv.app_id}`); db.prepare('UPDATE interviews SET reminded_24h = 1 WHERE id = ?').run(iv.id); }
    if (left > 0 && left <= 3600000 && !iv.reminded_1h) { notify.emit('interview', `iv:${iv.id}:1h:${iv.starts_at}`, `Interview in 1 hour: ${iv.app_id}`, `${new Date(at).toLocaleTimeString('it-IT', { timeZone: iv.tz, hour: '2-digit', minute: '2-digit' })} · ${iv.meeting_url || iv.address || iv.type}`, `/applications/${iv.app_id}`); db.prepare('UPDATE interviews SET reminded_1h = 1 WHERE id = ?').run(iv.id); }
  }
  if (baseline) db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('notify_baseline', ?)").run(new Date().toISOString());
}
