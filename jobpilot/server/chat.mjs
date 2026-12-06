// Chats with the Orchestrator and the five agents, through the existing Claude Code CLI ("claude -p", the agents in
// .claude/agents, the project's CLAUDE.md). Chats run with the SAME unattended restrictions as scheduled runs:
// JOBSEARCH_UNATTENDED=1 (tracker refuses approve / reject / mark-sent / mark-submitted), the scheduler allow-list of
// tools, and permission mode dontAsk. A chat can never approve, send or submit anything.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CHAT_RULES = `You are being contacted through JobPilot's chat (local dashboard). Hard rules for this chat:
- You cannot approve, reject, send or submit anything, and you must not try (the tracker refuses it in this mode).
  If Mohamed asks for that, tell him to use the "Approve & Execute" / "Reject" buttons on the item in JobPilot.
- Never invent facts about Mohamed; use profile/candidate-profile.md and the approved CV only.
- You may prepare or revise drafts in outbox/ and record revisions with "node tools/tracker.mjs revise-draft" when asked.
- Answer briefly in the language Mohamed writes in.`;

export const AGENT_NAMES = ['orchestrator', 'career-analyst', 'job-researcher', 'application-manager', 'hr-followup', 'tracker-analyst'];

export function createChat({ db, root, logger, notify, claudeBin }) {
  const bin = claudeBin || process.env.JOBPILOT_CLAUDE_BIN || [path.join(os.homedir(), '.local', 'bin', 'claude.exe')].find(f => fs.existsSync(f)) || 'claude';
  const allowed = () => fs.readFileSync(path.join(root, 'scheduler', 'allowed-tools.txt'), 'utf8').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
  const active = new Map();

  function create({ agent, app_id = null, title = null }) {
    if (!AGENT_NAMES.includes(agent)) throw Object.assign(new Error('Unknown agent'), { status: 400 });
    if (app_id && !/^[A-Z]-\d{4}$/.test(app_id)) throw Object.assign(new Error('bad app id'), { status: 400 });
    const now = Date.now();
    const id = Number(db.prepare('INSERT INTO chats (agent, app_id, title, created, updated) VALUES (?,?,?,?,?)').run(agent, app_id, title || (app_id ? `${app_id}` : agent), now, now).lastInsertRowid);
    return get(id);
  }
  const get = (id) => {
    const c = db.prepare('SELECT * FROM chats WHERE id = ?').get(id); if (!c) throw Object.assign(new Error('not found'), { status: 404 });
    return { ...c, running: active.has(Number(id)), messages: db.prepare('SELECT id, role, text, at, status, usage FROM chat_messages WHERE chat_id = ? ORDER BY id').all(id).map(m => ({ ...m, usage: m.usage ? JSON.parse(m.usage) : null })) };
  };
  const list = ({ agent, app_id } = {}) => db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM chat_messages m WHERE m.chat_id = c.id) AS n FROM chats c WHERE (? IS NULL OR agent = ?) AND (? IS NULL OR app_id = ?) ORDER BY updated DESC LIMIT 100`).all(agent ?? null, agent ?? null, app_id ?? null, app_id ?? null);

  function send(chatId, text) {
    text = String(text || '').trim();
    if (!text || text.length > 8000) throw Object.assign(new Error('Message is empty or too long'), { status: 400 });
    const c = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId); if (!c) throw Object.assign(new Error('not found'), { status: 404 });
    if (active.has(Number(chatId))) throw Object.assign(new Error('The agent is still answering the previous message.'), { status: 409 });
    const now = Date.now();
    db.prepare('INSERT INTO chat_messages (chat_id, role, text, at) VALUES (?,?,?,?)').run(chatId, 'user', text, now);
    const reply = Number(db.prepare("INSERT INTO chat_messages (chat_id, role, text, at, status) VALUES (?,?,?,?, 'running')").run(chatId, 'agent', '', now).lastInsertRowid);
    db.prepare('UPDATE chats SET updated = ? WHERE id = ?').run(now, chatId);
    const session = c.claude_session || crypto.randomUUID();
    const args = ['-p', '--output-format', 'json', '--permission-mode', 'dontAsk', '--append-system-prompt', CHAT_RULES + (c.app_id ? `\nThis chat is about application ${c.app_id}: start with "node tools/tracker.mjs card --id ${c.app_id}".` : '')];
    if (c.agent !== 'orchestrator') args.push('--agent', c.agent);
    args.push(c.claude_session ? '--resume' : '--session-id', session);
    args.push('--allowedTools', ...allowed());
    const child = spawn(bin.endsWith('.mjs') ? process.execPath : bin, bin.endsWith('.mjs') ? [bin, ...args] : args, { cwd: root, env: { ...process.env, JOBSEARCH_UNATTENDED: '1', JOBPILOT_CHAT: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    active.set(Number(chatId), child);
    let out = ''; let err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.stdin.end(text);
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } }, 15 * 60000);
    child.on('close', (code) => {
      clearTimeout(timer); active.delete(Number(chatId));
      let textOut = ''; let usage = null; let status = 'done';
      try {
        const j = JSON.parse(out.trim().split(/\r?\n/).filter(Boolean).pop());
        textOut = String(j.result ?? '').trim() || '(no answer)';
        usage = { duration_ms: j.duration_ms, num_turns: j.num_turns, input_tokens: j.usage?.input_tokens, output_tokens: j.usage?.output_tokens, cache_read: j.usage?.cache_read_input_tokens, total_cost_usd: j.total_cost_usd ?? null };
        if (j.is_error) status = 'error';
        if (j.session_id) db.prepare('UPDATE chats SET claude_session = ? WHERE id = ?').run(j.session_id, chatId);
      } catch {
        status = 'error'; textOut = `The agent did not answer (exit ${code}). ${String(err || out).trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 500)}`;
      }
      if (!c.claude_session && status !== 'error') db.prepare('UPDATE chats SET claude_session = COALESCE(claude_session, ?) WHERE id = ?').run(session, chatId);
      db.prepare('UPDATE chat_messages SET text = ?, status = ?, usage = ?, at = ? WHERE id = ?').run(textOut, status, usage ? JSON.stringify(usage) : null, Date.now(), reply);
      db.prepare('UPDATE chats SET updated = ? WHERE id = ?').run(Date.now(), chatId);
      if (status === 'error') notify?.emit('agent_failure', `chat:${chatId}:${reply}`, `${c.agent} chat failed`, textOut.slice(0, 200), `/agents/${c.agent}`);
    });
    return { ok: true, message_id: reply };
  }
  function cancel(chatId) { const ch = active.get(Number(chatId)); if (ch) { ch.kill(); return { ok: true }; } return { ok: false }; }
  const busy = () => [...active.keys()];
  return { create, get, list, send, cancel, busy };
}
