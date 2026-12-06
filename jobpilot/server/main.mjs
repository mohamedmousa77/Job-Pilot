#!/usr/bin/env node
// Starts the JobPilot server on 127.0.0.1 only. One instance at a time (lock file + port check).
//   node jobpilot/server/main.mjs [--open]
import fs from 'node:fs';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { loadConfig } from './config.mjs';
import { createApp } from './app.mjs';

const cfg = loadConfig();
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

if (fs.existsSync(cfg.lockFile)) {
  try {
    const l = JSON.parse(fs.readFileSync(cfg.lockFile, 'utf8'));
    if (l.pid !== process.pid && alive(l.pid)) { console.error(`JobPilot is already running (pid ${l.pid}) at http://127.0.0.1:${l.port}`); process.exit(3); }
  } catch { /* stale or unreadable lock: replaced below */ }
}

const app = createApp(cfg);
const server = http.createServer((req, res) => app.handle(req, res));
server.headersTimeout = 20000; server.requestTimeout = 30000;
server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${cfg.port} is already in use: is JobPilot already running?` : e.message);
  process.exit(4);
});
server.listen(cfg.port, cfg.host, () => {
  const a = server.address();
  if (a.address !== '127.0.0.1') { console.error('Refusing to run: not bound to 127.0.0.1'); process.exit(5); }
  fs.writeFileSync(cfg.lockFile, JSON.stringify({ pid: process.pid, port: a.port, started: new Date().toISOString() }));
  const url = `http://127.0.0.1:${a.port}/`;
  app.logger.info(`started pid ${process.pid} on ${a.address}:${a.port}`);
  console.log(`JobPilot running at ${url} (pid ${process.pid}). Stop: jobpilot\\jobpilot.ps1 stop`);
  if (process.argv.includes('--open')) spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
});

const stop = () => {
  app.logger.info('stopping');
  try { const l = JSON.parse(fs.readFileSync(cfg.lockFile, 'utf8')); if (l.pid === process.pid) fs.rmSync(cfg.lockFile, { force: true }); } catch { /* ignore */ }
  server.close(() => { app.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on('SIGINT', stop); process.on('SIGTERM', stop); process.on('SIGBREAK', stop);
