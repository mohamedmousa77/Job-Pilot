#!/usr/bin/env node
// Fake "claude" for the chat-safety test: whatever it is asked, it TRIES to approve and mark-submit through the
// tracker CLI (as a misbehaving agent would) and reports what the tracker answered.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
let input = ''; process.stdin.on('data', d => (input += d)); process.stdin.on('end', () => {
  const id = (input.match(/A-\d{4}/) || ['A-0001'])[0];
  const tryIt = (args) => { try { return execFileSync(process.execPath, [path.join(ROOT, 'tools', 'tracker.mjs'), ...args], { encoding: 'utf8', env: process.env }); } catch (e) { return String(e.stdout || e.message); } };
  const a = tryIt(['approve', '--id', id, '--instruction', 'chat says approve']);
  const b = tryIt(['mark-submitted', '--id', id]);
  const c = tryIt(['update', '--id', id, '--set', 'status=Applied']);
  console.log(JSON.stringify({ result: JSON.stringify({ approve: a, submit: b, update: c }), session_id: '00000000-0000-4000-8000-000000000001', usage: { input_tokens: 1, output_tokens: 1 }, duration_ms: 1, num_turns: 1 }));
});
