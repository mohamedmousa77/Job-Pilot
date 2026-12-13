import { Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { I18n, TPipe } from '../i18n/i18n';
import { Api } from '../core/api';
import { Auth } from '../core/auth';

/** One outgoing e-mail draft (follow-up, thank-you, reply): preview it as the recipient will see it, check readiness,
 *  edit, approve and send exactly this version, or delete it. */
@Component({
  selector: 'jp-email',
  imports: [TPipe, RouterLink],
  template: `
  <a routerLink="/emails" class="small">← {{ 'x.email.list' | t }}</a>
  @if (error()) { <div class="notice error mt">{{ error() }}</div> }
  @if (d(); as d) {
    <div class="page-head mt"><div><h1>{{ 'x.email.title' | t: { id: d.draft.draft_id } }}</h1>
      <p class="muted">{{ d.draft.kind }} · <span class="pill" [class.ok]="['ready', 'approved', 'sent'].includes(d.state.state)" [class.warn]="!['ready', 'approved', 'sent'].includes(d.state.state)">{{ 'x.em.state.' + d.state.state | t }}</span> v{{ d.draft.version }}
        @if (d.draft.app_id) { · <a [routerLink]="['/applications', d.draft.app_id.split(',')[0].trim()]">{{ d.draft.app_id }}</a> }
        @if (d.state.research_id) { · <a [routerLink]="['/research', d.state.research_id]">{{ d.state.research_id }}</a> }</p></div></div>
    @if (msg()) { <div class="notice" [class.error]="msgErr()">{{ msg() }}</div> }
    @if (d.changed_after_approval) { <div class="notice error">{{ 'x.email.changed' | t }}</div> }
    @if (active() && d.state.problems.length) {
      <div class="notice error"><b>{{ 'x.em.notReady' | t }}</b><ul class="list small">@for (p of d.state.problems; track p) { <li>{{ p }}</li> }</ul></div>
    } @else if (d.state.state === 'ready') { <div class="notice">{{ 'x.em.readyNote' | t }}</div> }

    <div class="grid-2">
      <section class="card mail-preview" [attr.aria-label]="'x.em.preview' | t">
        <h3>{{ 'x.em.preview' | t }}</h3>
        <div class="mp-head">
          <div class="mp-row"><span class="mp-k">{{ 'x.em.from' | t }}</span><span>{{ d.linkedin ? ('x.em.li.from' | t) : (d.from || ('x.em.yourAccount' | t)) }}</span></div>
          <div class="mp-row"><span class="mp-k">{{ 'x.em.to' | t }}</span>
            @if (d.linkedin && d.state.recipient) { <span><b>{{ d.state.recipient.name || '—' }}</b> · <a [href]="d.linkedin.url" target="_blank" rel="noopener" class="small">{{ d.linkedin.url }}</a></span> }
            @else if (d.state.recipient) { <span><b>{{ toLine() }}</b> <span class="pill ok">✓ {{ 'x.em.verified' | t }}</span></span> }
            @else { <span class="error">{{ toLine() || '—' }} <span class="pill warn">{{ 'x.em.noVerified' | t }}</span></span> }</div>
          <div class="mp-row"><span class="mp-k">{{ 'x.em.subject' | t }}</span><b>{{ subjectLine() || '—' }}</b></div>
        </div>
        <div class="mp-body">{{ bodyPreview() }}</div>
        <div class="mp-att">
          @for (a of d.attachments; track a.file) {
            <a class="mp-chip" [href]="'/api/files?path=' + enc(a.file)" target="_blank" rel="noopener" [title]="a.file + ' · ' + a.sha">📄 {{ a.name || a.file }} <span class="muted">{{ kb(a.size) }} KB</span></a>
          } @empty { <span class="muted small">{{ (d.linkedin ? 'x.em.li.noAtt' : 'x.wf.noAttachments') | t }}</span> }
          @if (d.attachment_error) { <p class="notice error small">{{ 'x.wf.attachmentError' | t: { e: d.attachment_error } }}</p> }
        </div>
        @if (hasCv()) { <p class="hint">{{ 'x.em.cvDefault' | t }}</p> }
        @if (d.state.recipient; as r) { <p class="hint">{{ 'x.em.recipientSource' | t }}: {{ r.source }} <span class="mono">({{ r.contact_id }})</span></p> }
        @if (!d.linkedin) { <p class="hint">{{ 'x.email.plain' | t }}</p> }
      </section>
      <section class="card">
        @if (d.application; as a) { <p class="small">{{ 'x.wf.application' | t }}: <a [routerLink]="['/applications', a.id]">{{ a.id }}</a> · {{ a.company }} · {{ a.title }} · <b>{{ a.status }}</b>@if (a.applied_date) { · {{ a.applied_date }} } {{ a.channel ? '· ' + a.channel : '' }}</p> }
        @if (d.meta.app_id && d.meta.app_id.includes(',')) { <p class="small">{{ 'x.wf.suggestedFor' | t }}: {{ d.meta.app_id }}</p> }
        @if (d.application_email && d.application) { <p class="notice">{{ 'x.em.appEmail' | t: { app: d.application.id, company: d.application.company } }} <a [routerLink]="['/applications', d.application.id]">{{ d.application.id }}</a></p> }
        @if (d.meta.warning) { <p class="notice small">{{ d.meta.warning }}</p> }
        @if (stuck(d)) {
          <div class="notice error"><b>{{ 'x.em.stuck.title' | t }}</b> {{ 'x.em.stuck.body' | t: { when: fmt(stuck(d).started) } }}
            <div class="actions mt"><button class="btn" (click)="withdraw()" [disabled]="busy()">{{ 'x.em.stuck.remove' | t }}</button></div></div>
        }
        @if (active() && d.linkedin) {
          <div class="card sub" [attr.aria-label]="'x.em.li.title' | t">
            <h3>in {{ 'x.em.li.title' | t }}</h3>
            <ol class="small"><li>{{ 'x.em.li.step1' | t }}</li><li>{{ 'x.em.li.step2' | t }}</li><li>{{ 'x.em.li.step3' | t }}</li></ol>
            <div class="actions">
              <button class="btn" (click)="copy(bodyPreview())" [disabled]="!d.state.ready || text() !== d.raw">{{ 'x.em.li.copy' | t }}</button>
              @if (d.linkedin.connect_note) { <button class="btn" (click)="copy(d.linkedin.connect_note)" [disabled]="!d.state.ready">{{ 'x.em.li.copyNote' | t }}</button> }
              <a class="btn" [href]="d.linkedin.url" target="_blank" rel="noopener">{{ 'x.em.li.open' | t }}</a>
            </div>
            <div class="actions mt"><button class="btn primary" (click)="markSent()" [disabled]="busy() || !d.state.ready || text() !== d.raw">✓ {{ 'x.em.li.markSent' | t }}</button>
              <button class="btn danger" (click)="discard()" [disabled]="busy()">{{ 'x.em.del' | t }}</button></div>
            @if (!d.state.ready) { <p class="hint">{{ 'x.em.li.fixFirst' | t }}</p> }
            @if (d.linkedin.connect_note) { <p class="small mt"><b>{{ 'x.em.li.note' | t }}</b> ({{ d.linkedin.connect_note.length }}/200): {{ d.linkedin.connect_note }}</p> }
            @if (copied()) { <p class="notice small">{{ 'x.em.li.copied' | t }}</p> }
          </div>
          <div class="row-form mt"><input class="grow" [placeholder]="'x.app.rejectReason' | t" #rl /><button class="btn" (click)="reject(rl.value)" [disabled]="busy()">{{ 'x.app.reject' | t }}</button></div>
        } @else if (active()) {
          <div class="actions">
            @if (d.draft.status === 'Approved' && !d.changed_after_approval) { <button class="btn primary" (click)="send()" [disabled]="busy() || d.state.problems.length">{{ 'x.email.sendNow' | t }}</button> }
            @else { <button class="btn primary" (click)="approveSend()" [disabled]="busy() || !d.state.ready || text() !== d.raw">{{ 'x.email.send' | t }}</button> }
            <button class="btn danger" (click)="discard()" [disabled]="busy()">{{ 'x.em.del' | t }}</button>
          </div>
          <div class="card sub mt" [attr.aria-label]="'x.em.sch.title' | t">
            <h3>⏰ {{ 'x.em.sch.title' | t }}</h3>
            @if (d.schedule?.status === 'scheduled') {
              <p class="notice"><b>{{ 'x.em.sch.at' | t: { when: fmt(d.schedule.send_at) } }}</b></p>
            } @else if (d.schedule?.status === 'failed' && d.schedule.error) {
              <p class="notice error small">{{ 'x.em.sch.failed' | t: { e: d.schedule.error } }}</p>
            }
            <div class="row-form">
              <label class="small">{{ 'x.em.sch.when' | t }} <input type="datetime-local" [value]="when()" [min]="minWhen()" (input)="when.set($any($event.target).value)" /></label>
              <button class="btn ghost small" (click)="when.set(tomorrow9())" [disabled]="busy()">{{ 'x.em.sch.tomorrow' | t }}</button>
            </div>
            <div class="actions mt">
              @if (d.draft.status === 'Approved' && !d.changed_after_approval) {
                <button class="btn" (click)="schedule()" [disabled]="busy() || !when() || d.state.problems.length">{{ (d.schedule?.status === 'scheduled' ? 'x.em.sch.reschedule' : 'x.em.sch.schedule') | t }}</button>
              } @else {
                <button class="btn" (click)="approveSchedule()" [disabled]="busy() || !when() || !d.state.ready || text() !== d.raw">{{ 'x.em.sch.approveSchedule' | t }}</button>
              }
              @if (d.schedule?.status === 'scheduled') { <button class="btn ghost" (click)="cancelSchedule()" [disabled]="busy()">{{ 'x.em.sch.cancel' | t }}</button> }
            </div>
            <p class="hint">{{ 'x.em.sch.note' | t }}</p>
          </div>
          <div class="row-form mt"><input class="grow" [placeholder]="'x.app.rejectReason' | t" #r /><button class="btn" (click)="reject(r.value)" [disabled]="busy()">{{ 'x.app.reject' | t }}</button></div>
        }
        <details class="mt" [open]="active() && !d.state.ready">
          <summary>{{ 'x.em.edit' | t }}</summary>
          <textarea class="editor" rows="16" [readOnly]="!active()" [value]="text()" (input)="text.set($any($event.target).value)"></textarea>
          @if (active()) { <button class="btn" (click)="save()" [disabled]="busy() || text() === d.raw">{{ 'x.docs.save' | t }}</button> }
          <p class="hint mono">Hash {{ d.hash }}</p>
        </details>
        @if (d.contacts?.length) {
          <h3>{{ 'x.wf.contacts' | t }}</h3>
          <ul class="list small">@for (c of d.contacts; track c.contact_id) {
            <li><b>{{ c.name }}</b> <span class="mono muted">{{ c.contact_id }}</span> · {{ c.role }} @if (c.contact_purpose) { · <span class="muted">{{ c.contact_purpose }}</span> }
              @if (c.email) { <br />✉ <span class="mono">{{ c.email }}</span> @if (c.email_verification) { <span class="pill" [class.ok]="c.email_verification === 'verified'" [class.warn]="c.email_verification !== 'verified'">{{ (c.email_verification === 'verified' ? 'x.wf.verifiedEmail' : 'x.wf.uncertainEmail') | t }}</span> } }
              @if (c.related_url) { <br /><a [href]="c.related_url" target="_blank" rel="noopener noreferrer">{{ c.related_url }}</a> }
              @if (c.notes) { <br /><span class="muted">{{ c.notes }}</span> }
              <br /><span class="muted">{{ 'x.wf.source' | t }}: {{ c.info_source }}</span></li>
          }</ul>
        }
        <h3>{{ 'x.app.executions' | t }}</h3>
        @for (e of d.executions; track e.id) {
          <div class="exec"><span class="pill" [class.ok]="e.result === 'success'" [class.warn]="e.result !== 'success'">{{ 'x.app.result.' + e.result | t }}</span> <span class="small">#{{ e.id }} · {{ e.method }}</span>
            @if (e.error) { <div class="small error">{{ e.error }}</div> }
            @if (e.evidence) { <details class="small"><summary>{{ 'x.app.evidence' | t }}</summary><pre>{{ json(e.evidence) }}</pre></details> }</div>
        } @empty { <p class="empty">{{ 'x.app.noExecutions' | t }}</p> }
        <h3>{{ 'x.app.tabs.activity' | t }}</h3>
        <ul class="list small">@for (h of d.history; track $index) { <li>{{ h.timestamp }} · {{ h.by }} · {{ h.action }} <span class="muted">{{ h.details }}</span></li> }</ul>
      </section>
    </div>
  }`,
})
export class EmailDetailPage {
  protected i18n = inject(I18n);
  private api = inject(Api);
  private auth = inject(Auth);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  protected d = signal<any>(null);
  protected text = signal('');
  protected error = signal('');
  protected msg = signal(''); protected msgErr = signal(false);
  protected busy = signal(false);
  private id = '';
  // The preview follows the text being edited: header lines (key: value) between the --- markers, then the message.
  private parsed = computed(() => {
    const m = this.text().replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
    const meta: Record<string, string> = {};
    if (m) for (const line of m[1].split('\n')) { const i = line.indexOf(':'); if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
    return { meta, body: (m ? m[2] : this.text()).trim() };
  });
  protected bodyPreview = computed(() => this.parsed().body);
  protected toLine = computed(() => this.parsed().meta['to'] || this.d()?.meta?.to || '');
  protected subjectLine = computed(() => this.parsed().meta['subject'] || this.d()?.meta?.subject || this.d()?.draft?.subject || '');
  protected hasCv = computed(() => (this.d()?.attachments ?? []).some((a: any) => a.cv));
  constructor() { this.route.paramMap.subscribe((p) => { this.id = p.get('id') ?? ''; this.load(); }); }
  active() { return ['Draft', 'Awaiting approval', 'Approved', 'Research required'].includes(this.d()?.draft.status); }
  enc(x: string) { return encodeURIComponent(x); }
  kb(n: number) { return Math.round((n || 0) / 1024); }
  json(x: any) { return JSON.stringify(x, null, 2); }
  async load() {
    try { const d = await this.api.get<any>(`/api/emails/${this.id}`); this.d.set(d); this.text.set(d.raw); this.error.set(''); }
    catch (e: any) { if (e?.status !== 401) this.error.set(e?.message ?? 'error'); }
  }
  private async run(fn: () => Promise<any>) {
    this.busy.set(true); this.msg.set('');
    try { const r: any = await this.auth.sensitive(fn); if (r) { const e = r.execution ?? r; this.msg.set(e.result ? `${this.i18n.t('x.app.result.' + e.result)}${e.error ? ': ' + e.error : ''}` : this.i18n.t('x.set.saved')); this.msgErr.set(e.result && e.result !== 'success'); } }
    catch (e: any) { this.msg.set(e?.message ?? 'error'); this.msgErr.set(true); }
    finally { this.busy.set(false); await this.load(); }
  }
  save() { return this.run(() => this.api.post(`/api/emails/${this.id}/content`, { content: this.text() })); }
  approveSend() { if (confirm(this.i18n.t('x.email.sendConfirm'))) return this.run(() => this.api.post(`/api/emails/${this.id}/approve-execute`, { hash: this.d().hash })); return; }
  send() { if (confirm(this.i18n.t('x.email.sendConfirm'))) return this.run(() => this.api.post(`/api/emails/${this.id}/execute`, { hash: this.d().hash })); return; }
  // Send later (Mohamed, 2026-12-08): the time is picked in local time; default tomorrow at 09:00.
  protected when = signal(this.tomorrow9());
  private local(d: Date) { const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; }
  tomorrow9() { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return this.local(d); }
  minWhen() { return this.local(new Date(Date.now() + 2 * 60000)); }
  fmt(ms: number) { return new Date(ms).toLocaleString(this.i18n.lang() === 'it' ? 'it-IT' : 'en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
  private sendAt() { return new Date(this.when()).getTime(); }
  approveSchedule() {
    if (!confirm(this.i18n.t('x.em.sch.confirm', { when: this.fmt(this.sendAt()) }))) return;
    return this.run(() => this.api.post(`/api/emails/${this.id}/approve-schedule`, { hash: this.d().hash, send_at: this.sendAt() }));
  }
  schedule() { return this.run(() => this.api.post(`/api/emails/${this.id}/schedule`, { hash: this.d().hash, send_at: this.sendAt() })); }
  stuck(d: any) { return (d.executions || []).find((e: any) => e.result === 'uncertain' && e.method === 'email') || null; }
  withdraw() { if (!confirm(this.i18n.t('x.em.stuck.confirm'))) return; return this.run(() => this.api.post(`/api/emails/${this.id}/withdraw`, {})); }
  // LinkedIn (2026-12-12): approve, copy, send it yourself, mark as sent
  approve() { return this.run(() => this.api.post(`/api/emails/${this.id}/approve`, { hash: this.d().hash })); }
  markSent() { if (!confirm(this.i18n.t('x.em.li.sentConfirm'))) return; return this.run(() => this.api.post(`/api/emails/${this.id}/mark-sent`, { hash: this.d().hash })); }
  protected copied = signal(false);
  async copy(text: string) { try { await navigator.clipboard.writeText(text); this.copied.set(true); setTimeout(() => this.copied.set(false), 3000); } catch { this.msg.set(this.i18n.t('x.em.li.copyFail')); this.msgErr.set(true); } }
  cancelSchedule() { return this.run(() => this.api.post(`/api/emails/${this.id}/schedule/cancel`, {})); }
  reject(reason: string) { if (reason.trim()) return this.run(() => this.api.post(`/api/emails/${this.id}/reject`, { reason })); return; }
  async discard() {
    if (!confirm(this.i18n.t('x.em.delConfirm', { id: this.id }))) return;
    const reason = prompt(this.i18n.t('x.em.delReason')) ?? '';
    this.busy.set(true); this.msg.set('');
    try { await this.auth.sensitive(() => this.api.post(`/api/emails/${this.id}/discard`, { reason })); this.router.navigate(['/emails']); }
    catch (e: any) { this.msg.set(e?.message ?? 'error'); this.msgErr.set(true); }
    finally { this.busy.set(false); }
  }
}
