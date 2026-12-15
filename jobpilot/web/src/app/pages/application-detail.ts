import { Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { I18n, TPipe } from '../i18n/i18n';
import { Api } from '../core/api';
import { Auth } from '../core/auth';
import { ChatBox } from '../shared/chat';

const MOVABLE = ['Acknowledged', 'Screening', 'Assessment', 'Interview', 'Offer', 'Accepted', 'Rejected', 'Withdrawn', 'No response', 'Closed - project on hold'];
const SUBMITTED = ['Applied', 'No response', 'Acknowledged', 'Screening', 'Assessment', 'Interview', 'Offer', 'Accepted', 'Rejected', 'Withdrawn'];

@Component({
  selector: 'jp-application',
  imports: [TPipe, RouterLink, ChatBox],
  template: `
  <a routerLink="/applications" class="small">← {{ 'x.app.back' | t }}</a>
  @if (error()) { <div class="notice error mt">{{ error() }}</div> }
  @if (d(); as d) {
    <div class="page-head mt">
      <div><h1>{{ d.app.company }}: {{ d.app.title }}</h1>
        <p class="muted"><span class="mono">{{ d.app.app_id }}</span> · <span class="pill col-{{ d.app.board.column }}">{{ 'board.' + d.app.board.column | t }}</span> <span class="status">{{ d.app.status }}</span>
        @if (d.app.url) { · <a [href]="d.app.url" target="_blank" rel="noopener noreferrer">{{ 'x.app.url' | t }} ↗</a> }</p></div>
      <button class="btn ghost" (click)="load()">{{ 'common.retry' | t }}</button>
    </div>
    @if (msg()) { <div class="notice" [class.error]="msgErr()">{{ msg() }}</div> }
    <div class="tabs" role="tablist">
      @for (t of tabs; track t) { <button role="tab" [class.on]="tab() === t" (click)="tab.set(t)">{{ 'x.app.tabs.' + t | t }}</button> }
    </div>

    @switch (tab()) {
      @case ('overview') {
        <div class="grid-2">
          <section class="card">
            <dl class="kv">
              <dt>{{ 'x.app.position' | t }}</dt><dd>{{ d.app.title }} · {{ d.app.location || '—' }} · {{ d.app.work_mode || '—' }}</dd>
              <dt>{{ 'x.app.fit' | t }}</dt><dd>{{ d.vacancy?.fit_score ?? '—' }} <span class="muted small">{{ d.vacancy?.fit_reason }}</span></dd>
              <dt>{{ 'x.app.gaps' | t }}</dt><dd class="small">{{ d.vacancy?.gaps || '—' }}</dd>
              <dt>{{ 'x.app.salary' | t }}</dt><dd>{{ d.vacancy?.salary || ('cc.salary.not_disclosed' | t) }}</dd>
              <dt>{{ 'x.app.contract' | t }}</dt><dd>{{ d.vacancy?.contract || ('cc.contractUnknown' | t) }}</dd>
              <dt>{{ 'x.app.verified' | t }}</dt><dd>{{ i18n.date(d.vacancy?.verified_date) || '—' }}</dd>
              <dt>{{ 'x.app.cv' | t }}</dt><dd class="mono">{{ d.app.cv_version || '—' }}</dd>
              <dt>{{ 'x.app.applied' | t }}</dt><dd>{{ d.app.applied_date ? i18n.date(d.app.applied_date) : '—' }} {{ d.app.channel ? '· ' + d.app.channel : '' }}</dd>
              <dt>{{ 'x.wf.method' | t }}</dt><dd>{{ methodOf(d.app.channel) }}</dd>
              <dt>{{ 'x.app.url' | t }}</dt><dd>@if (d.app.url) { <a [href]="d.app.url" target="_blank" rel="noopener noreferrer">{{ 'x.wf.openPosting' | t }} ↗</a> } @else { — }</dd>
            </dl>
            @if (d.same_company.length) { <p class="small warn-text">⚠ {{ 'x.app.sameCompany' | t }}: @for (s of d.same_company; track s.id) { <a [routerLink]="['/applications', s.id]">{{ s.id }}</a> ({{ s.status }}) } </p> }
            @if (isSubmitted()) {
              <h3>{{ 'x.app.moveTo' | t }}</h3>
              <div class="row-form">
                <select #st><option value="">—</option>@for (m of movable; track m) { <option [value]="m" [disabled]="m === d.app.status">{{ m }}</option> }</select>
                <input #rs [placeholder]="'x.app.rejectReason' | t" class="grow" />
                <button class="btn" (click)="move(st.value, rs.value)" [disabled]="busy()">{{ 'common.save' | t }}</button>
              </div>
              <p class="hint">{{ 'x.app.moveHint' | t }}</p>
            }
          </section>

          <section class="card">
            @if (isSubmitted() && !['Accepted', 'Rejected', 'Withdrawn', 'No response'].includes(d.app.status)) {
              <div class="manual-box">
                <b>{{ 'x.em.li.boxTitle' | t }}</b>
                <p class="small">{{ 'x.em.li.boxHint' | t }}</p>
                <div class="actions">
                  <input class="grow" type="url" placeholder="https://www.linkedin.com/in/..." #liu (input)="liUrl.set(liu.value)" [attr.aria-label]="'x.em.li.url' | t" />
                  <input [placeholder]="'x.em.li.name' | t" #lin [attr.aria-label]="'x.em.li.name' | t" />
                </div>
                <div class="actions">
                  <input class="grow" [placeholder]="'x.em.li.reason' | t" #lir maxlength="200" [attr.aria-label]="'x.em.li.reason' | t" />
                  <label class="small"><input type="checkbox" #lirf /> {{ 'x.em.li.referral' | t }}</label>
                  <button class="btn primary" (click)="prepareLinkedIn(liu.value, lin.value, lir.value, lirf.checked)" [disabled]="busy() || !liUrl().trim()">{{ 'x.em.li.prepare' | t }}</button>
                </div>
              </div>
            }
            @if (canAct() && d.plan?.method === 'manual') {
              <div class="manual-box">
                <b>{{ 'x.wf.manualTitle' | t }}</b>
                <p class="small">{{ 'x.wf.manualText' | t: { p: d.plan.platform?.name, r: d.plan.platform?.reason } }}</p>
                <div class="actions">
                  @if (d.app.url) { <a class="btn primary" [href]="d.app.url" target="_blank" rel="noopener noreferrer">{{ 'x.wf.openPosting' | t }} ↗</a> }
                  <label>{{ 'x.wf.markDate' | t }}<input type="date" [value]="manualDate()" [max]="todayIso" (input)="manualDate.set($any($event.target).value)" /></label>
                  <input class="grow" [placeholder]="'x.wf.markEvidence' | t" #mev />
                  <input class="grow" type="url" [placeholder]="'x.em.li.optional' | t" #mli [attr.aria-label]="'x.em.li.url' | t" />
                  <button class="btn" (click)="markSubmitted(mev.value, mli.value)" [disabled]="busy()">{{ 'x.wf.markSubmitted' | t }}</button>
                </div>
                <p class="hint">{{ 'x.wf.markHint' | t }}</p>
              </div>
            }
            <h2>{{ 'x.app.package' | t }} <span class="mono muted small">{{ 'x.app.packageHash' | t: { h: d.package.hash } }}</span></h2>
            <p class="hint">{{ 'x.app.covers' | t }}</p>
            <ul class="list small">
              @for (p of d.package.parts; track p.role) { <li><b>{{ p.role }}</b> <span class="mono muted">{{ p.file }}</span></li> }
              @for (m of d.package.missing; track m) { <li class="error">{{ 'x.app.missingCv' | t }}: {{ m }}</li> }
            </ul>
            @if (d.package.placeholders.length) {
              <div class="notice error small"><b>{{ 'x.app.missing' | t }}</b>
                <ul>@for (p of d.package.placeholders; track $index) { <li>{{ p.text }} <span class="mono">({{ p.file }})</span></li> }</ul></div>
            }
            @if (d.package.approval; as ap) {
              @if (ap.valid) { <p class="pill ok">{{ 'x.app.approvalValid' | t }}</p> } @else { <p class="notice error small">{{ 'x.app.approvalInvalid' | t: { r: ap.reason } }}</p> }
            }
            @if (canAct()) {
              <h3>{{ 'x.app.how' | t }}</h3>
              @if (d.plan?.method === 'email') { <p>{{ 'x.app.method.email' | t }} → <b>{{ d.plan.to }}</b></p> }
              @else if (d.plan?.method === 'manual') { <p>{{ 'x.app.method.manual' | t }}</p><p class="hint">{{ 'x.app.manualNote' | t: { r: d.plan.platform?.reason } }}</p> }
              @else if (d.plan?.method) { <p>{{ 'x.app.method.portal' | t: { p: d.plan.platform?.name } }}</p> }
              @if (d.plan?.declarations?.length) {
                <p class="small">{{ 'x.app.declarations' | t }}</p>
                @for (dc of d.plan.declarations; track dc.id) { <label class="check"><input type="checkbox" [checked]="confirmed().includes(dc.id)" (change)="toggleDecl(dc.id)" /> {{ dc.label }}</label> }
              }
              <div class="actions">
                @if (d.app.url && d.plan?.method !== 'manual') { <a class="btn" [href]="d.app.url" target="_blank" rel="noopener noreferrer">{{ 'x.wf.openPosting' | t }} ↗</a> }
                @if (d.app.status !== 'Approved' || !d.package.approval?.valid) {
                  <button class="btn" (click)="approve()" [disabled]="busy() || !d.package.can_approve">{{ 'x.app.approve' | t }}</button>
                  <button class="btn primary" (click)="approveExecute()" [disabled]="busy() || !d.package.can_approve">{{ 'x.app.approveExecute' | t }}</button>
                } @else {
                  <button class="btn primary" (click)="execute()" [disabled]="busy()">{{ 'x.app.execute' | t }}</button>
                  @if (d.plan?.method === 'manual') {
                    <span class="row-form"><input type="date" [value]="manualDate()" (input)="manualDate.set($any($event.target).value)" [attr.aria-label]="'x.app.submittedDate' | t" />
                    <input type="url" [placeholder]="'x.em.li.optional' | t" #mli2 [attr.aria-label]="'x.em.li.url' | t" />
                    <button class="btn" (click)="manual(mli2.value)" [disabled]="busy()">{{ 'x.app.submittedManually' | t }}</button></span>
                  }
                }
              </div>
              <div class="row-form mt">
                <input class="grow" [placeholder]="'x.app.rejectReason' | t" [value]="reason()" (input)="reason.set($any($event.target).value)" />
                <button class="btn danger" (click)="reject()" [disabled]="busy() || !reason().trim()">{{ 'x.app.reject' | t }}</button>
              </div>
            }
            <h3>{{ 'x.app.executions' | t }}</h3>
            @for (e of d.executions; track e.id) {
              <div class="exec"><span class="pill" [class.ok]="e.result === 'success'" [class.warn]="e.result !== 'success'">{{ 'x.app.result.' + e.result | t }}</span>
                <span class="small">#{{ e.id }} · {{ e.method }} · {{ i18n.date(isoOf(e.started)) }} {{ i18n.time(isoOf(e.started)) }}</span>
                @if (e.error) { <div class="small error">{{ e.error }}</div> }
                @if (e.evidence) { <details class="small"><summary>{{ 'x.app.evidence' | t }}</summary><pre>{{ json(e.evidence) }}</pre></details> }
              </div>
            } @empty { <p class="empty">{{ 'x.app.noExecutions' | t }}</p> }
          </section>
        </div>

        <section class="card">
          <h2>{{ 'x.app.interviews' | t }}</h2>
          <table class="compact"><tbody>
            @for (iv of d.interviews; track iv.id) {
              <tr><td>{{ 'x.app.round' | t }} {{ iv.round }}</td><td>{{ fmtRome(iv.starts_at) }}</td><td>{{ 'x.app.ivTypes.' + iv.type | t }}</td><td>{{ iv.meeting_url || iv.address || '' }}</td><td>{{ iv.contact || '' }}</td>
                <td><select [value]="iv.status" (change)="ivStatus(iv, $any($event.target).value)">@for (s of ivStatuses; track s) { <option [value]="s">{{ 'x.app.ivStatuses.' + s | t }}</option> }</select></td></tr>
            } @empty { <tr><td class="empty">{{ 'x.app.noInterviews' | t }}</td></tr> }
          </tbody></table>
          <details class="mt"><summary>{{ 'x.app.addInterview' | t }}</summary>
            <form class="form-grid" (submit)="$event.preventDefault(); addInterview()">
              <label>{{ 'x.app.round' | t }}<input type="number" min="1" [value]="iv().round" (input)="setIv('round', $any($event.target).value)" /></label>
              <label>{{ 'x.app.type' | t }}<select [value]="iv().type" (change)="setIv('type', $any($event.target).value)">@for (t of ivTypes; track t) { <option [value]="t">{{ 'x.app.ivTypes.' + t | t }}</option> }</select></label>
              <label>{{ 'x.app.when' | t }}<input type="datetime-local" required [value]="iv().local_time" (input)="setIv('local_time', $any($event.target).value)" /></label>
              <label>{{ 'x.app.duration' | t }}<input type="number" min="5" [value]="iv().duration_min" (input)="setIv('duration_min', $any($event.target).value)" /></label>
              <label>{{ 'x.app.contact' | t }}<input [value]="iv().contact" (input)="setIv('contact', $any($event.target).value)" /></label>
              <label>{{ 'x.app.meeting' | t }}<input type="url" [value]="iv().meeting_url" (input)="setIv('meeting_url', $any($event.target).value)" /></label>
              <label>{{ 'x.app.address' | t }}<input [value]="iv().address" (input)="setIv('address', $any($event.target).value)" /></label>
              <label class="wide">{{ 'x.app.notes' | t }}<textarea rows="2" [value]="iv().notes" (input)="setIv('notes', $any($event.target).value)"></textarea></label>
              <button class="btn primary" type="submit" [disabled]="busy()">{{ 'common.save' | t }}</button>
            </form>
          </details>
        </section>
      }

      @case ('documents') {
        <section class="card">
          <ul class="list">
            @if (docs()?.cv; as cv) { <li class="row"><span><b>CV</b> <span class="mono">{{ cv.version }}</span></span>@if (cv.file) { <a class="btn small" [href]="fileUrl(cv.file)" target="_blank">{{ 'x.docs.openPdf' | t }}</a> } @else { <span class="error">{{ 'x.app.missingCv' | t }}</span> }</li> }
            @for (doc of docs()?.docs ?? []; track doc.id) {
              <li><div class="row"><span><b>{{ doc.kind }}</b> <span class="mono muted small">{{ doc.file }}</span> @if (doc.status) { <span class="pill subtle">{{ doc.status }} v{{ doc.version }}</span> }</span>
                <span>@if (doc.exists) { <button class="btn small" (click)="openDoc(doc)">{{ 'x.docs.view' | t }}</button> }</span></div>
                @if (doc.versions?.length) { <div class="small muted">{{ 'x.docs.versions' | t }}: @for (v of doc.versions; track v.file) { <button class="link" (click)="compare(v.file, doc.file)">v{{ v.version }}</button> } </div> }
              </li>
            }
          </ul>
        </section>
        @if (editing(); as ed) {
          <section class="card">
            <h2 class="mono">{{ ed.file }}</h2>
            @if (ed.editable) { <p class="hint">{{ 'x.docs.editWarn' | t }}</p> }
            <textarea class="editor" rows="22" [readOnly]="!ed.editable" [value]="ed.text" (input)="editText.set($any($event.target).value)"></textarea>
            @if (ed.editable) {
              <div class="row-form"><input class="grow" [placeholder]="'x.docs.reason' | t" #why /><button class="btn primary" (click)="saveDoc(ed.file, why.value)" [disabled]="busy()">{{ 'x.docs.save' | t }}</button></div>
            }
          </section>
        }
        @if (diffLines(); as dl) {
          <section class="card"><h2>{{ 'x.docs.compare' | t }}</h2>
            <pre class="diff">@for (l of dl; track $index) {<span [class.add]="l.op === '+'" [class.del]="l.op === '-'">{{ l.op === '=' ? ' ' : l.op }} {{ l.text }}
</span>}</pre></section>
        }
        <section class="card">
          <h2>{{ 'x.docs.revision' | t }}</h2>
          <div class="row-form"><input class="grow" [placeholder]="'x.docs.revisionPh' | t" #rev /><button class="btn" (click)="revision(rev.value); rev.value = ''" [disabled]="busy()">{{ 'x.agents.send' | t }}</button></div>
        </section>
        @if (!isSubmitted()) {
          <section class="card">
            <h2>{{ 'x.docs.tailored' | t }}</h2><p class="hint">{{ 'x.docs.tailoredText' | t }}</p>
            @if (cvs(); as s) {
              <label>{{ 'x.docs.lang' | t }} <select [value]="tLang()" (change)="tLang.set($any($event.target).value)"><option value="it">IT</option><option value="en">EN</option></select></label>
              <h3>{{ 'x.docs.skillsOrder' | t }}</h3>
              <ul class="list small">@for (i of skillOrder(); track i; let k = $index) {
                <li class="row"><label class="check"><input type="checkbox" [checked]="!omit().includes(i)" (change)="toggleOmit(i)" /> {{ lbl(s.skills[i].label) }}</label>
                  <span><button class="btn small" (click)="moveSkill(k, -1)" [disabled]="k === 0">{{ 'x.docs.up' | t }}</button> <button class="btn small" (click)="moveSkill(k, 1)" [disabled]="k === skillOrder().length - 1">{{ 'x.docs.down' | t }}</button></span></li> }</ul>
              <h3>{{ 'x.docs.bulletsOrder' | t }}</h3>
              @for (e of s.experience; track e.i) {
                <details><summary>{{ lbl(e.title) }}</summary><ol class="small">
                  @for (j of bulletOrder(e.i); track j; let k = $index) { <li>{{ lbl(e.bullets[j].text) }} <button class="btn small" (click)="moveBullet(e.i, k, -1)" [disabled]="k === 0">{{ 'x.docs.up' | t }}</button></li> }
                </ol></details>
              }
              <button class="btn primary mt" (click)="buildCv()" [disabled]="busy()">{{ 'x.docs.build' | t }}</button>
            } @else { <button class="btn" (click)="loadCv()">{{ 'x.docs.tailored' | t }}…</button> }
          </section>
        }
      }

      @case ('messages') {
        <section class="card"><h2>{{ 'x.mail.drafts' | t }}</h2>
          <ul class="list">@for (m of messageDrafts(); track m.id) { <li class="row"><span><a [routerLink]="['/emails', m.id]">{{ m.id }}</a> · {{ m.kind }} → {{ m.to || '?' }}: {{ m.subject }}</span><span class="pill subtle">{{ m.status }}</span></li> } @empty { <li class="empty">{{ 'x.mail.none' | t }}</li> }</ul></section>
        <section class="card"><h2>{{ 'x.mail.messages' | t }}</h2>
          <ul class="list">@for (m of d.mail; track m.message_id) { <li><b>{{ m.direction === 'in' ? '←' : '→' }} {{ m.subject }}</b> <span class="muted small">{{ m.from_addr }} · {{ i18n.date(m.received) }} · {{ m.folder }}</span><div class="small muted">{{ 'x.mail.match' | t }}: {{ m.match_reason }}</div><div class="small">{{ m.preview }}</div></li> } @empty { <li class="empty">{{ 'x.mail.none' | t }}</li> }</ul></section>
        <section class="card"><h2>{{ 'x.mail.interactions' | t }}</h2>
          <ul class="list small">@for (i of d.interactions; track i.interaction_id) { <li>{{ i.date }} · {{ i.direction }} · {{ i.type }}: {{ i.summary }}</li> } @empty { <li class="empty">{{ 'x.mail.none' | t }}</li> }</ul></section>
      }

      @case ('activity') {
        <section class="card"><h2>{{ 'x.app.tabs.activity' | t }}</h2>
          <ul class="timeline tall">@for (h of activity(); track $index) { <li><span class="time">{{ h.at.slice(0, 16) }}</span><span class="who">{{ h.who }}</span><span class="what">{{ h.action }} <b>{{ h.item }}</b></span><span class="details">{{ h.details }}</span></li> }</ul>
        </section>
        <details class="card"><summary>Review card</summary><pre class="small">{{ d.card_text }}</pre></details>
      }
      @case ('chat') { <section class="card"><jp-chat agent="application-manager" [appId]="d.app.app_id" /></section> }
    }
  }`,
})
export class ApplicationDetailPage {
  protected i18n = inject(I18n);
  private api = inject(Api);
  private auth = inject(Auth);
  private route = inject(ActivatedRoute);
  protected tabs = ['overview', 'documents', 'messages', 'activity', 'chat'];
  protected movable = MOVABLE;
  protected ivTypes = ['phone', 'video', 'in-person'];
  protected ivStatuses = ['scheduled', 'completed', 'cancelled', 'rescheduled'];
  protected tab = signal('overview');
  private deepLinked = false;
  protected d = signal<any>(null);
  protected docs = signal<any>(null);
  protected error = signal('');
  protected msg = signal(''); protected msgErr = signal(false);
  protected busy = signal(false);
  protected liUrl = signal('');
  protected reason = signal('');
  protected confirmed = signal<string[]>([]);
  protected todayIso = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  protected manualDate = signal(this.todayIso);
  protected editing = signal<{ file: string; text: string; editable: boolean } | null>(null);
  protected editText = signal('');
  protected diffLines = signal<{ op: string; text: string }[] | null>(null);
  protected cvs = signal<any>(null);
  protected tLang = signal('it');
  protected skillOrder = signal<number[]>([]);
  protected omit = signal<number[]>([]);
  protected bullets = signal<Record<number, number[]>>({});
  protected iv = signal<any>({ round: 1, type: 'video', local_time: '', duration_min: 60, contact: '', meeting_url: '', address: '', notes: '' });
  private id = '';
  private router = inject(Router);
  // Mohamed, 2026-12-12: paste the recruiter's LinkedIn profile -> the message is prepared at once and opened for review
  async prepareLinkedIn(url: string, name: string, reason = '', referral = false) {
    this.busy.set(true); this.note('');
    try { const r: any = await this.auth.sensitive(() => this.api.post(`/api/applications/${this.id}/linkedin-message`, { url: url.trim(), name: name.trim(), reason: reason.trim(), referral })); this.router.navigate(['/emails', r.draft_id]); }
    catch (e: any) { this.note(e?.message ?? 'error', true); }
    finally { this.busy.set(false); }
  }
  protected isSubmitted = computed(() => SUBMITTED.includes(this.d()?.app.status));
  protected canAct = computed(() => ['Draft', 'Awaiting approval', 'Approved'].includes(this.d()?.app.status));
  protected messageDrafts = computed(() => (this.docs()?.docs ?? []).filter((x: any) => x.role === 'message'));
  protected activity = computed(() => {
    const d = this.d(); if (!d) return [];
    return [
      ...d.history.map((h: any) => ({ at: h.timestamp, who: h.by, action: h.action, item: h.item_id, details: h.details })),
      ...d.activity.map((l: any) => ({ at: l.timestamp, who: l.agent, action: l.action, item: l.entity_id, details: l.details })),
      ...d.approvals.map((p: any) => ({ at: p.timestamp, who: p.decided_by, action: `decision: ${p.decision}`, item: p.subject_id, details: `${p.instruction}${p.content_hash ? ' · package ' + p.content_hash : ''}` })),
    ].sort((a: any, b: any) => (a.at < b.at ? 1 : -1));
  });
  constructor() { this.route.paramMap.subscribe((p) => { this.id = p.get('id') ?? ''; this.load(); }); }
  isoOf(ms: number) { return new Date(ms).toISOString(); }
  json(x: any) { return JSON.stringify(x, null, 2); }
  lbl(v: any) { return typeof v === 'string' ? v : v?.[this.i18n.lang()] ?? v?.it ?? ''; }
  fileUrl(f: string) { return `/api/files?path=${encodeURIComponent(f)}`; }
  fmtRome(iso: string) { return new Date(iso).toLocaleString(this.i18n.locale(), { timeZone: 'Europe/Rome', dateStyle: 'medium', timeStyle: 'short' }); }
  async load() {
    try {
      this.d.set(await this.api.get(`/api/applications/${this.id}`));
      this.docs.set(await this.api.get(`/api/applications/${this.id}/documents`));
      this.error.set('');
      const qp = this.route.snapshot.queryParamMap;
      if (qp.get('tab') && this.tabs.includes(qp.get('tab')!) && !this.deepLinked) {
        this.deepLinked = true; this.tab.set(qp.get('tab')!);
        const docs = (this.docs() as any)?.docs ?? [];
        const want = qp.get('open');
        const doc = docs.find((x: any) => x.exists && x.kind === want) ?? (want === 'cover-letter' ? docs.find((x: any) => x.exists && x.kind === 'submission') : null);
        if (want === 'cover-letter' && !docs.some((x: any) => x.exists && x.kind === 'cover-letter')) this.note(this.i18n.t('x.app.noCoverLetter'));
        if (doc) await this.openDoc(doc);
      }
    } catch (e: any) { if (e?.status !== 401) this.error.set(e?.message ?? 'error'); }
  }
  private note(m: string, err = false) { this.msg.set(m); this.msgErr.set(err); }
  private async run(fn: () => Promise<any>, ok?: (r: any) => string) {
    this.busy.set(true); this.note('');
    try { const r = await this.auth.sensitive(fn); if (r) this.note(ok ? ok(r) : this.i18n.t('x.set.saved'), r?.result === 'failed' || r?.execution?.result === 'failed'); await this.load(); }
    catch (e: any) { this.note(e?.message ?? 'error', true); await this.load(); }
    finally { this.busy.set(false); }
  }
  private execMsg = (r: any) => { const e = r.execution ?? r; return `${this.i18n.t('x.app.result.' + e.result)}${e.error ? ': ' + e.error : ''}${e.evidence?.receipt ? ' · ' + e.evidence.receipt : ''}`; };
  toggleDecl(id: string) { this.confirmed.update((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id])); }
  approve() { return this.run(() => this.api.post(`/api/applications/${this.id}/approve`, { package_hash: this.d().package.hash })); }
  methodOf(ch: string | null) { return /^manual/i.test(ch || '') ? this.i18n.t('x.wf.manual') : /^automated/i.test(ch || '') ? this.i18n.t('x.wf.automated') : this.isSubmitted() ? this.i18n.t('x.wf.unknownMethod') : '—'; }
  markSubmitted(evidence: string, li = '') {
    const date = this.manualDate(); if (!date || !confirm(this.i18n.t('x.wf.markConfirm', { d: date }))) return;
    return this.run(async () => { const r = await this.api.post(`/api/applications/${this.id}/mark-submitted`, { date, evidence }); await this.liAfter(li); return r; }, () => this.i18n.t(li.trim() ? 'x.em.li.markDoneLi' : 'x.wf.markDone'));
  }
  approveExecute() { if (!confirm(this.i18n.t('x.app.executeConfirm'))) return; return this.run(() => this.api.post(`/api/applications/${this.id}/approve-execute`, { package_hash: this.d().package.hash, confirmations: this.confirmed() }), this.execMsg); }
  execute() { if (!confirm(this.i18n.t('x.app.executeConfirm'))) return; return this.run(() => this.api.post(`/api/applications/${this.id}/execute`, { package_hash: this.d().package.approval?.hash ?? this.d().package.hash, confirmations: this.confirmed() }), this.execMsg); }
  manual(li = '') { return this.run(async () => { const r = await this.api.post(`/api/applications/${this.id}/submitted-manually`, { package_hash: this.d().package.approval?.hash, date: this.manualDate() }); await this.liAfter(li); return r; }, () => this.i18n.t(li.trim() ? 'x.em.li.markDoneLi' : 'x.set.saved')); }
  // 2026-12-13: optional recruiter LinkedIn pasted while marking submitted -> message prepared (no navigation)
  private async liAfter(li: string) { if (li.trim()) await this.api.post(`/api/applications/${this.id}/linkedin-message`, { url: li.trim() }); }
  reject() { return this.run(() => this.api.post(`/api/applications/${this.id}/reject`, { reason: this.reason() })); }
  move(status: string, reason: string) { if (status) return this.run(() => this.api.post(`/api/applications/${this.id}/status`, { status, reason })); return; }
  setIv(k: string, v: any) { this.iv.update((x) => ({ ...x, [k]: v })); }
  addInterview() { return this.run(() => this.api.post('/api/interviews', { ...this.iv(), app_id: this.id, tz: 'Europe/Rome' })); }
  ivStatus(iv: any, status: string) {
    const local = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iv.starts_at)).replace(' ', 'T');
    return this.run(() => this.api.post(`/api/interviews/${iv.id}`, { ...iv, local_time: local, status }));
  }
  async openDoc(doc: any) {
    this.diffLines.set(null);
    const r = await this.api.get<{ text: string }>(this.fileUrl(doc.file));
    this.editing.set({ file: doc.file, text: r.text, editable: !!doc.editable }); this.editText.set(r.text);
  }
  async compare(a: string, b: string) { const r = await this.api.get<any>(`/api/diff?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`); this.diffLines.set(r.lines); }
  saveDoc(file: string, why: string) { return this.run(() => this.api.post(`/api/applications/${this.id}/documents`, { file, content: this.editText(), reason: why }), () => this.i18n.t('x.set.saved')).then(() => this.editing.set(null)); }
  revision(text: string) { if (text.trim()) return this.run(() => this.api.post(`/api/applications/${this.id}/revision`, { instruction: text }), () => this.i18n.t('x.docs.revisionSent')); return; }
  async loadCv() { const s = await this.api.get<any>('/api/cv/structure'); this.cvs.set(s); this.skillOrder.set(s.skills.map((x: any) => x.i)); }
  toggleOmit(i: number) { this.omit.update((l) => (l.includes(i) ? l.filter((x) => x !== i) : [...l, i])); }
  moveSkill(k: number, dir: number) { this.skillOrder.update((l) => { const a = [...l]; [a[k], a[k + dir]] = [a[k + dir], a[k]]; return a; }); }
  bulletOrder(e: number) { return this.bullets()[e] ?? this.cvs().experience[e].bullets.map((b: any) => b.j); }
  moveBullet(e: number, k: number, dir: number) { const a = [...this.bulletOrder(e)]; [a[k], a[k + dir]] = [a[k + dir], a[k]]; this.bullets.update((m) => ({ ...m, [e]: a })); }
  buildCv() { return this.run(() => this.api.post(`/api/applications/${this.id}/tailored-cv`, { lang: this.tLang(), skills_order: this.skillOrder(), omit_skill_groups: this.omit(), bullets_order: this.bullets() }), (r) => this.i18n.t('x.docs.built', { n: r.cv.name })); }
}
