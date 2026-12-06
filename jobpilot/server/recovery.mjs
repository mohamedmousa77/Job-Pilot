// Backups and recovery (C3: nothing is ever deleted automatically). Restore = tracker restore with:
// 1) verification of the chosen backup (SHA-256 + opens as a tracker), 2) a test restore on a COPY with a
// comparison against the current tracker, 3) Mohamed's typed confirmation + password, 4) a safety backup of the
// current tracker, 5) the copy under the tracker lock, 6) validation after the restore.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ROOT, TRACKER, SHEETS, load, listBackups, verifyBackup, backupNow, diskStatus, withLock, history, transact } from '../../tools/lib/store.mjs';

const trackerBackupDir = () => path.join(path.dirname(TRACKER), 'backups');
const snapDir = () => path.join(ROOT, 'backups', 'nightly');
const counts = (db) => Object.fromEntries(Object.keys(SHEETS).map(s => [s, db[s].length]));

export function snapshots() {
  const d = snapDir(); if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => {
    const mf = path.join(d, e.name, 'MANIFEST.json');
    if (!fs.existsSync(mf)) return { name: e.name, manifest: false };
    try { const m = JSON.parse(fs.readFileSync(mf, 'utf8')); return { name: e.name, manifest: true, created: m.created, reason: m.reason, files: m.files, bytes: m.bytes }; } catch { return { name: e.name, manifest: false, error: 'unreadable manifest' }; }
  }).sort((a, b) => b.name.localeCompare(a.name));
}
export const overview = () => ({ disk: diskStatus(ROOT), tracker: listBackups().reverse(), snapshots: snapshots(), tracker_path: path.relative(ROOT, TRACKER), retention: 'Backups are never deleted automatically. Only you delete them, here or in Explorer.' });

const runNode = (args) => new Promise((resolve) => execFile(process.execPath, args, { cwd: ROOT, timeout: 600000, windowsHide: true, maxBuffer: 50 * 1024 * 1024 }, (err, stdout) => { let j = null; try { j = JSON.parse(stdout); } catch { /* ignore */ } resolve({ ok: !err, json: j, text: String(stdout).slice(-2000) }); }));
export async function createManual(reason = 'manual-jobpilot') {
  const safe = String(reason).replace(/[^a-z0-9-]/gi, '-').slice(0, 40) || 'manual';
  const t = await withLock(async () => backupNow(safe));
  const v = await verifyBackup(t.file);
  const snap = await runNode([path.join(ROOT, 'tools', 'backup.mjs'), 'snapshot', '--reason', safe]);
  return { ok: !!(v.ok && snap.ok), tracker: { file: t.file, verified: v.ok, counts: v.counts }, snapshot: snap.json || { ok: false, output: snap.text } };
}
export async function verify(kind, name) {
  if (kind === 'tracker') return verifyBackup(name);
  if (kind === 'snapshot') { const r = await runNode([path.join(ROOT, 'tools', 'backup.mjs'), 'verify', path.basename(name)]); return r.json || { ok: false, output: r.text }; }
  throw Object.assign(new Error('kind must be tracker|snapshot'), { status: 400 });
}

// Step 1+2: verify and test-restore on a copy, compare with the current tracker.
export async function testRestore(name) {
  const src = path.join(trackerBackupDir(), path.basename(name));
  if (!fs.existsSync(src)) throw Object.assign(new Error('Backup not found'), { status: 404 });
  const v = await verifyBackup(path.basename(name));
  if (!v.ok) return { ok: false, verification: v, message: 'The backup failed verification; it cannot be restored.' };
  const tmp = path.join(os.tmpdir(), `jobpilot-restore-test-${Date.now()}.xlsx`);
  fs.copyFileSync(src, tmp);
  try {
    const restored = await load(tmp); const current = await load(TRACKER);
    const c1 = counts(restored), c0 = counts(current);
    const ids = (db) => new Set(db.Applications.map(a => a.app_id));
    const lostApps = [...ids(current)].filter(x => !ids(restored).has(x));
    const changedStatus = current.Applications.filter(a => { const r = restored.Applications.find(x => x.app_id === a.app_id); return r && r.status !== a.status; }).map(a => ({ id: a.app_id, now: a.status, after_restore: restored.Applications.find(x => x.app_id === a.app_id).status }));
    return { ok: true, backup: path.basename(name), verification: v, counts_after_restore: c1, counts_now: c0, applications_lost_by_restore: lostApps, status_changes_by_restore: changedStatus, confirm_phrase: `RESTORE ${path.basename(name)}` };
  } finally { fs.rmSync(tmp, { force: true }); }
}
// Steps 3-6. Called only after testRestore, with the exact confirmation phrase, and with a fresh password (sensitive route).
export async function restore(name, phrase) {
  const base = path.basename(name);
  if (phrase !== `RESTORE ${base}`) throw Object.assign(new Error(`Type exactly: RESTORE ${base}`), { status: 400 });
  const test = await testRestore(base);
  if (!test.ok) throw Object.assign(new Error(test.message), { status: 409 });
  const src = path.join(trackerBackupDir(), base);
  const result = await withLock(async () => {
    const safety = backupNow(`before-restore-${base.replace(/\.xlsx$/, '').slice(-20)}`);
    const tmp = TRACKER + `.restore-${process.pid}.xlsx`;
    fs.copyFileSync(src, tmp);
    fs.renameSync(tmp, TRACKER);
    const after = await load(TRACKER);
    return { safety_backup: safety.file, counts: counts(after) };
  });
  await transact((db) => { history(db, { item_type: 'document', item_id: 'tracker', action: 'restored', by: 'Mohamed', via: 'jobpilot', details: `restored from ${base}; safety copy of the previous tracker: ${result.safety_backup}` }); });
  return { ok: true, restored_from: base, ...result, undo: `To undo, restore ${result.safety_backup}.` };
}
// Manual deletion only (Mohamed's explicit request, typed confirmation, password).
export function deleteBackup(kind, name, phrase) {
  const base = path.basename(name);
  if (phrase !== `DELETE ${base}`) throw Object.assign(new Error(`Type exactly: DELETE ${base}`), { status: 400 });
  const target = kind === 'tracker' ? path.join(trackerBackupDir(), base) : path.join(snapDir(), base);
  if (!fs.existsSync(target)) throw Object.assign(new Error('not found'), { status: 404 });
  fs.rmSync(target, { recursive: true, force: true });
  return { ok: true, deleted: base };
}
export const RECOVERY_STEPS = [
  'Tracker: Settings > Backups and recovery > choose a backup > "Test restore" (runs on a copy), then type the confirmation and your password. The current tracker is copied first, so a restore can be undone.',
  'Files (letters, profile, scheduler, JobPilot): every nightly snapshot in backups\\nightly\\<date>\\ is a plain copy with MANIFEST.json (SHA-256). Copy the file you need back with Explorer, then run "Verify".',
  'Scheduled tasks: powershell -NoProfile -ExecutionPolicy Bypass -File scheduler\\register-tasks.ps1 re-creates them.',
  'JobPilot login data: data\\jobpilot\\jobpilot.db is in every nightly snapshot. If it is lost, run node jobpilot\\server\\cli.mjs set-password.',
];
