// Scheduled e-mail sends (Mohamed, 2026-12-08): "once I approved the email it should not be sent right away: I can approve
// it and schedule it, e.g. tomorrow morning".
// - Scheduling happens only together with (or after) Mohamed's approval, with a fresh password (SENS route).
// - At send time the normal executor path runs: the draft must still be Approved, its text must still be the approved
//   text (hash) and it must still be ready (verified recipient, approved CV). Otherwise nothing is sent and he is notified.
// - A send that is more than MAX_LATE_MS late (JobPilot/PC was off) is NOT sent: he is asked to reschedule.
// - Only one schedule per draft; it can be cancelled or moved until it starts.
export const MAX_LATE_MS = 12 * 3600000;
const MAX_AHEAD_MS = 30 * 86400000;

export function createScheduler({ db, executor, notify, logger, now = () => Date.now() }) {
  const get = (id) => db.prepare('SELECT * FROM scheduled_sends WHERE draft_id = ?').get(id) || null;
  const set = (id, fields) => {
    const cols = Object.keys(fields);
    db.prepare(`UPDATE scheduled_sends SET ${cols.map(c => `${c} = ?`).join(', ')}, updated = ? WHERE draft_id = ?`).run(...cols.map(c => fields[c]), now(), id);
  };
  const err = (m, status = 400) => Object.assign(new Error(m), { status, code: 'bad_input', expose: true });

  function schedule(draftId, { sendAt, hash }) {
    const t = Number(sendAt);
    if (!Number.isFinite(t)) throw err('Choose a valid date and time.');
    if (t < now() + 60000) throw err('Choose a time at least one minute from now (or use Approve & Send).');
    if (t > now() + MAX_AHEAD_MS) throw err('A send can be scheduled at most 30 days ahead.');
    if (!hash) throw err('Missing e-mail version.');
    const cur = get(draftId);
    if (cur && cur.status === 'sending') throw err('This e-mail is being sent right now.', 409);
    if (cur && cur.status === 'sent') throw err('This e-mail was already sent.', 409);
    // 2026-12-09: "uncertain" = handed to Outlook but not in Sent Mail (stuck in the Outbox). It is NOT sent, but a copy is
    // still queued in Outlook and can go out at any moment, so a second send is refused (the old message said "already sent").
    if (cur && cur.status === 'uncertain') throw err('Not sent yet: this e-mail is waiting in the Outlook Outbox since the last attempt and Outlook may still send it. It cannot be scheduled again until that copy is sent or removed.', 409);
    db.prepare(`INSERT INTO scheduled_sends (draft_id, send_at, hash, created, status, updated, error) VALUES (?,?,?,?, 'scheduled', ?, NULL)
      ON CONFLICT(draft_id) DO UPDATE SET send_at = excluded.send_at, hash = excluded.hash, status = 'scheduled', updated = excluded.updated, error = NULL`).run(draftId, t, hash, now(), now());
    return { ok: true, scheduled: get(draftId) };
  }
  function cancel(draftId) {
    const cur = get(draftId);
    if (!cur || cur.status !== 'scheduled') throw err('There is no pending scheduled send for this e-mail.', 404);
    set(draftId, { status: 'cancelled' });
    return { ok: true, scheduled: get(draftId) };
  }
  // after the stuck Outlook copy was removed (executor.withdraw): the old schedule is closed, a new one can be set
  function release(draftId) { const cur = get(draftId); if (cur && cur.status === 'uncertain') set(draftId, { status: 'cancelled', error: 'The copy waiting in the Outlook Outbox was removed: not sent.' }); return get(draftId); }
  const active = () => db.prepare("SELECT * FROM scheduled_sends WHERE status IN ('scheduled','sending')").all();

  let busy = false;
  async function runDue() {
    if (busy) return []; busy = true;
    const done = [];
    try {
      const due = db.prepare("SELECT * FROM scheduled_sends WHERE status = 'scheduled' AND send_at <= ? ORDER BY send_at").all(now());
      for (const s of due) {
        if (now() - s.send_at > MAX_LATE_MS) {
          set(s.draft_id, { status: 'failed', error: 'Not sent: JobPilot was not running at the scheduled time (more than 12 hours late). Reschedule it or send it now.' });
          notify?.emit('execution', `sched:${s.draft_id}:${s.send_at}`, `${s.draft_id}: scheduled send missed`, 'JobPilot was not running at the scheduled time. Nothing was sent: reschedule it or send it now.', `/emails/${s.draft_id}`);
          done.push({ id: s.draft_id, result: 'missed' }); continue;
        }
        set(s.draft_id, { status: 'sending' });
        try {
          const r = await (executor.executeDraft || executor.executeEmail)(s.draft_id, { hash: s.hash });
          set(s.draft_id, { status: r.result === 'success' ? 'sent' : 'uncertain', error: null });
          done.push({ id: s.draft_id, result: r.result });
        } catch (e) {
          set(s.draft_id, { status: 'failed', error: String(e.message || e).slice(0, 500) });
          notify?.emit('execution', `sched:${s.draft_id}:${s.send_at}:fail`, `${s.draft_id}: scheduled send NOT sent`, String(e.message || e).slice(0, 300), `/emails/${s.draft_id}`);
          logger?.error?.(e);
          done.push({ id: s.draft_id, result: 'failed', error: e.message });
        }
      }
    } finally { busy = false; }
    return done;
  }
  return { get, schedule, cancel, release, active, runDue };
}
