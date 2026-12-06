#!/usr/bin/env node
// JobPilot administration (run in a terminal on this PC):
//   node jobpilot/server/cli.mjs set-password     set or change the JobPilot password (typed hidden; never stored in plain text)
//   node jobpilot/server/cli.mjs status           is the server running, is a password set
//   node jobpilot/server/cli.mjs logout-all       end every session and forget every trusted device
import fs from 'node:fs';
import { loadConfig } from './config.mjs';
import { openDb, audit } from './db.mjs';
import { setPassword, isConfigured, MIN_PASSWORD_LENGTH } from './auth.mjs';

const cfg = loadConfig();
const cmd = process.argv[2];

function askHidden(prompt) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) return reject(new Error('This command needs a real terminal (the password is typed hidden).'));
    process.stdout.write(prompt);
    process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.setEncoding('utf8');
    let value = '';
    const onData = (ch) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') { cleanup(); process.stdout.write('\n'); return resolve(value); }
        if (c === '\u0003') { cleanup(); process.stdout.write('\n'); return reject(new Error('cancelled')); }
        if (c === '\u0008' || c === '\u007f') { value = value.slice(0, -1); continue; }
        if (c >= ' ') value += c;
      }
    };
    const cleanup = () => { process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.off('data', onData); };
    process.stdin.on('data', onData);
  });
}

const db = openDb(cfg.dbFile);
try {
  if (cmd === 'set-password') {
    const a = await askHidden(`New JobPilot password (min ${MIN_PASSWORD_LENGTH} characters): `);
    const b = await askHidden('Repeat it: ');
    if (a !== b) { console.error('The two passwords differ. Nothing changed.'); process.exitCode = 1; }
    else { setPassword(db, a); console.log('Password set. Every session and trusted device was signed out.'); }
  } else if (cmd === 'status') {
    let running = null;
    if (fs.existsSync(cfg.lockFile)) { const l = JSON.parse(fs.readFileSync(cfg.lockFile, 'utf8')); try { process.kill(l.pid, 0); running = l; } catch { /* stale */ } }
    console.log(JSON.stringify({ password_set: isConfigured(db), running: !!running, ...(running ? { pid: running.pid, url: `http://127.0.0.1:${running.port}/` } : {}), data: cfg.dataDir }, null, 2));
  } else if (cmd === 'logout-all') {
    db.exec('DELETE FROM sessions; UPDATE devices SET revoked = 1;'); audit(db, 'logout-all-cli'); console.log('All sessions ended, trusted devices forgotten.');
  } else {
    console.log('Usage: node jobpilot/server/cli.mjs set-password | status | logout-all'); process.exitCode = 2;
  }
} catch (e) { console.error(e.message); process.exitCode = 1; } finally { db.close(); }
