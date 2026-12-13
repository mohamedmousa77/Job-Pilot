// 2026-12-10: a scheduled run that dies (e.g. no internet) leaves its top-level claim ("claimed"), so the automatic retry
// is refused ("another run is already doing this") and the work is skipped for the day. run-task.ps1 calls this after a
// FAILED run: claims of that task type taken by this run (claimed at or after its start) are marked failed.
// Usage: node tools/release-claims.mjs --type daily-followup --since "2026-12-10 12:53:00" [--reason "..."]
import { transact } from './lib/store.mjs';
const arg = (k) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : ''; };
const type = arg('type'), since = arg('since'), reason = arg('reason') || 'run ended with an error';
if (!type || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(since)) { console.log(JSON.stringify({ ok: false, error: 'usage: --type T --since "YYYY-MM-DD HH:MM:SS"' })); process.exit(2); }
const pad = (n) => String(n).padStart(2, '0'); const d = new Date();
const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const released = await transact((db) => {
  const rows = db.Tasks.filter(t => t.type === type && t.status === 'claimed' && String(t.claimed_at) >= since);
  for (const t of rows) Object.assign(t, { status: 'failed', finished_at: stamp, result: `released: ${reason}` });
  return rows.map(t => t.task_id);
});
console.log(JSON.stringify({ ok: true, released }));
