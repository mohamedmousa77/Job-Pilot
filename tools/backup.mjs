#!/usr/bin/env node
// Project snapshots (C3, approved by Mohamed 2026-12-05). Backups are NEVER deleted automatically.
//   node tools/backup.mjs nightly            snapshot of the project files -> backups/nightly/<stamp>/ (+ manifest, verified)
//   node tools/backup.mjs snapshot --reason R   same, on demand (e.g. before a configuration change)
//   node tools/backup.mjs list               snapshots with date, size, file count, verification
//   node tools/backup.mjs verify [name]      re-hash every file of one snapshot (or all) against its manifest
// The tracker itself is also copied by `node tools/tracker.mjs backup` (data/backups/). node_modules, build output,
// lock files and the backups folders themselves are not copied.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROOT, diskStatus, localStamp } from './lib/store.mjs';

const DEST = path.join(ROOT, 'backups', 'nightly');
const INCLUDE = ['CLAUDE.md', 'README.md', 'package.json', 'package-lock.json', '.claude', 'docs', 'profile', 'outbox', 'reports', 'scheduler', 'tools', 'data', 'jobpilot', 'logs'];
const SKIP_DIR = new Set(['node_modules', 'dist', '.angular', 'backups', '.git']);
const SKIP_FILE = /(\.lock$|\.tmp-\d+\.xlsx$|^~\$|-wal$|-shm$)/;
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const out = (o) => { console.log(JSON.stringify(o, null, 2)); process.exitCode = o.ok ? 0 : 1; };

function* walk(rel) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return;
  const st = fs.statSync(abs);
  if (st.isFile()) { if (!SKIP_FILE.test(path.basename(rel))) yield rel; return; }
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    if (e.isDirectory() && SKIP_DIR.has(e.name)) continue;
    yield* walk(path.join(rel, e.name));
  }
}

function snapshot(reason) {
  const d = new Date();
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}_${d.toTimeString().slice(0, 8).replace(/:/g, '')}`;
  const safe = String(reason).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'manual';
  const dir = path.join(DEST, `${stamp}-${safe}`);
  const disk = diskStatus(ROOT);
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  for (const top of INCLUDE) for (const rel of walk(top)) {
    const src = path.join(ROOT, rel), dst = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    files.push({ path: rel.replace(/\\/g, '/'), size: fs.statSync(dst).size, sha256: sha(dst), source_sha256: sha(src) });
  }
  const manifest = { created: localStamp(), reason, files: files.length, bytes: files.reduce((s, f) => s + f.size, 0), entries: files };
  fs.writeFileSync(path.join(dir, 'MANIFEST.json'), JSON.stringify(manifest, null, 1));
  const v = verify(path.basename(dir));
  // a file that changed while it was being copied is reported, never silently accepted
  const changedDuringCopy = files.filter(f => f.sha256 !== f.source_sha256).map(f => f.path);
  return { ok: v.ok && !changedDuringCopy.length, snapshot: path.relative(ROOT, dir), files: files.length, bytes: manifest.bytes, verified: v.ok, changed_during_copy: changedDuringCopy, disk };
}

function verify(name) {
  const dir = path.join(DEST, path.basename(name));
  const mf = path.join(dir, 'MANIFEST.json');
  if (!fs.existsSync(mf)) return { name, ok: false, error: 'no MANIFEST.json' };
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  const bad = [];
  for (const e of m.entries) {
    const f = path.join(dir, e.path);
    if (!fs.existsSync(f)) bad.push({ path: e.path, problem: 'missing' });
    else if (sha(f) !== e.sha256) bad.push({ path: e.path, problem: 'hash mismatch' });
  }
  return { name: path.basename(dir), ok: bad.length === 0, files: m.entries.length, bad };
}

function list() {
  if (!fs.existsSync(DEST)) return [];
  return fs.readdirSync(DEST).sort().map(n => {
    const mf = path.join(DEST, n, 'MANIFEST.json');
    if (!fs.existsSync(mf)) return { name: n, manifest: false };
    const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
    return { name: n, created: m.created, reason: m.reason, files: m.files, bytes: m.bytes };
  });
}

const [cmd, ...rest] = process.argv.slice(2);
const arg = (k) => { const i = rest.indexOf(`--${k}`); return i >= 0 ? rest[i + 1] : undefined; };
if (cmd === 'nightly') out(snapshot('nightly'));
else if (cmd === 'snapshot') out(snapshot(arg('reason') || 'manual'));
else if (cmd === 'list') out({ ok: true, disk: diskStatus(ROOT), snapshots: list() });
else if (cmd === 'verify') { const names = rest[0] ? [rest[0]] : list().map(s => s.name); const r = names.map(verify); out({ ok: r.every(x => x.ok), results: r }); }
else { console.log('Usage: node tools/backup.mjs nightly | snapshot --reason R | list | verify [name]'); process.exitCode = 2; }
