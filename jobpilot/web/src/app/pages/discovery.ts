import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { I18n, TPipe } from '../i18n/i18n';
import { Api } from '../core/api';
import { Auth } from '../core/auth';

@Component({
  selector: 'jp-discovery',
  imports: [TPipe, RouterLink],
  template: `
  <div class="page-head"><div><h1>{{ 'x.disc.title' | t }}</h1><p class="muted">{{ 'x.disc.subtitle' | t: { n: list().length } }}</p></div>
    <button class="btn ghost" (click)="ngOnInit()">{{ 'common.retry' | t }}</button></div>
  @if (error()) { <div class="notice error">{{ error() }}</div> }
  @if (msg()) { <div class="notice" [class.error]="msgErr()">{{ msg() }}</div> }
  @if (d(); as d) {
    <section class="card">
      <h2>{{ 'x.disc.sources' | t }}</h2>
      @if (d.note) { <p class="hint">{{ d.note }}</p> }
      @if (d.sources.length) {
        <div class="table-scroll"><table class="compact">
          <thead><tr>@for (c of srcCols; track c) { <th>{{ 'x.disc.cols.' + c | t }}</th> }</tr></thead>
          <tbody>@for (s of d.sources.slice(0, 40); track $index) {
            <tr><td>{{ s.source }} <span class="muted small">{{ s.query }}</span></td><td class="mono small">{{ s.run }}</td>
              <td><span class="pill" [class.ok]="s.status === 'ok'" [class.warn]="s.status !== 'ok'">{{ s.status }}</span></td>
              <td>{{ s.found ?? '—' }}</td><td>{{ s.new ?? '—' }}</td><td class="small">{{ s.started || '—' }}{{ s.duration_s != null ? ' · ' + s.duration_s + ' s' : '' }}</td><td class="small">{{ s.reason || '' }}</td></tr>
          }</tbody></table></div>
      } @else { <p class="empty">{{ 'x.disc.noSources' | t }}</p> }
    </section>
    <div class="filters card">
      <input class="grow" type="search" [placeholder]="'common.search' | t" [value]="q()" (input)="q.set($any($event.target).value)" />
      <label>{{ 'x.disc.status' | t }}<select [value]="status()" (change)="status.set($any($event.target).value)"><option value="open">{{ 'x.disc.onlyOpen' | t }}</option><option value="">{{ 'x.disc.statusAll' | t }}</option>@for (s of statuses(); track s) { <option [value]="s">{{ s }}</option> }</select></label>
      <label>{{ 'x.disc.minScore' | t }}<input type="number" class="narrow" [value]="min()" (input)="min.set($any($event.target).value)" /></label>
      <label>{{ 'x.wf.stageLabel' | t }}<select [value]="stage()" (change)="stage.set($any($event.target).value)"><option value="">{{ 'x.disc.statusAll' | t }}</option>@for (s of stages; track s) { <option [value]="s">{{ 'x.wf.stage.' + s | t }} ({{ d.funnel.by_stage[s] }})</option> }</select></label>
      <label>{{ 'x.wf.freshLabel' | t }}<select [value]="fresh()" (change)="fresh.set($any($event.target).value)"><option value="">{{ 'x.disc.statusAll' | t }}</option>@for (s of freshCats; track s) { <option [value]="s">{{ 'x.wf.fresh.' + s | t }}</option> }<option value="updated_recently">{{ 'x.wf.fresh.updatedRecently' | t }}</option></select></label>
    </div>
    @if (view()) { <p class="notice">{{ 'x.wf.view' | t }}: <b>{{ 'x.wf.views.' + view() | t }}</b> ({{ list().length }}) · <a href="" (click)="$event.preventDefault(); view.set('')">{{ 'x.wf.clearView' | t }}</a></p> }
    <div class="split">
      <section class="card list-pane">
        <ul class="list">@for (v of list(); track v.id) {
          <li class="pick" [class.on]="sel()?.id === v.id" (click)="sel.set(v)"><div class="row"><b>{{ v.title }}</b>@if (v.fit_score != null) { <span class="score">{{ v.fit_score }}</span> }</div>
            <div class="small muted">{{ v.company }} · {{ v.location || '—' }} · {{ v.source || '—' }}@if (v.stale) { · <span class="warn-text">{{ 'x.disc.stale' | t }}</span> }</div>
            <div class="small"><span class="stage-pill">{{ 'x.wf.stage.' + v.progress.stage | t }}</span> · {{ 'x.wf.fresh.' + v.freshness.category | t }}@if (v.freshness.category === 'unknown' && v.freshness.updated) { · {{ 'x.wf.updated' | t }} {{ v.freshness.updated }} }</div></li>
        } @empty { <li class="empty">{{ 'apps.empty' | t }}</li> }</ul>
      </section>
      @if (sel(); as v) {
        <section class="card">
          <h2>{{ v.title }} <span class="mono muted small">{{ v.id }}</span></h2>
          <p class="muted">{{ v.company }} · {{ v.location || '—' }} · {{ v.work_mode || '—' }} · {{ v.contract || ('cc.contractUnknown' | t) }} · {{ v.salary || ('cc.salary.not_disclosed' | t) }}</p>
          <p>@if (v.url) { <a [href]="v.url" target="_blank" rel="noopener noreferrer">{{ v.url }}</a> }</p>
          <dl class="kv small"><dt>{{ 'x.disc.discovered' | t }}</dt><dd>{{ v.discovered_date || '—' }}</dd><dt>{{ 'x.wf.published' | t }}</dt><dd>{{ v.freshness.published || ('x.wf.unknownPub' | t) }}@if (v.freshness.age_days != null) { ({{ 'x.wf.ageDays' | t: { n: v.freshness.age_days } }}) } · {{ 'x.wf.fresh.' + v.freshness.category | t }}</dd><dt>{{ 'x.wf.updated' | t }}</dt><dd>{{ v.freshness.updated || '—' }}</dd><dt>{{ 'x.wf.stillOpen' | t }}</dt><dd>{{ v.progress.still_open }}</dd><dt>{{ 'x.wf.stageLabel' | t }}</dt><dd><b>{{ 'x.wf.stage.' + v.progress.stage | t }}</b></dd><dt>{{ 'x.wf.why' | t }}</dt><dd>{{ v.progress.reason }}</dd>@if (v.progress.same_company_applications.length) { <dt>{{ 'x.wf.sameCompany' | t }}</dt><dd>{{ v.progress.same_company_applications.join(', ') }}</dd> }<dt>{{ 'x.app.verified' | t }}</dt><dd>{{ v.verified_date || '—' }} {{ v.verification || '' }}</dd><dt>{{ 'x.disc.status' | t }}</dt><dd>{{ v.status }} @if (v.application) { · <a [routerLink]="['/applications', v.application.id]">{{ v.application.id }}</a> ({{ v.application.status }}) }</dd></dl>
          <h3>{{ 'x.disc.breakdown' | t }}</h3>
          @if (v.score_breakdown) {
            <table class="compact"><tbody>@for (b of entries(v.score_breakdown); track b[0]) { <tr><td>{{ b[0] }}</td><td class="bar-cell"><span class="hbar" [style.width.%]="pct(b[1])"></span></td><td class="mono">{{ fmt(b[1]) }}</td></tr> }</tbody></table>
          } @else { <p class="hint">{{ 'x.disc.noBreakdown' | t }}</p><p class="small">{{ v.fit_reason || '—' }}</p> }
          @if (v.strengths?.length) { <h3>{{ 'x.disc.strengths' | t }}</h3><ul class="small">@for (s of v.strengths; track $index) { <li>{{ s }}</li> }</ul> }
          <h3>{{ 'x.disc.missingReq' | t }}</h3>
          @if (v.missing_requirements?.length) { <ul class="small">@for (s of v.missing_requirements; track $index) { <li>{{ s }}</li> }</ul> } @else { <p class="small">{{ v.gaps || '—' }}</p> }
          <h3>{{ 'x.disc.method' | t }}</h3>
          <p class="small">{{ v.apply_method || '—' }} · {{ 'x.disc.automation' | t }}: <span class="pill" [class.ok]="v.automation.automation === 'supported'" [class.subtle]="v.automation.automation !== 'supported'">{{ 'x.set.automation.' + v.automation.automation | t }}</span> {{ v.automation.platform }}</p>
          @if (v.automation.reason) { <p class="hint">{{ v.automation.reason }}</p> }
          @if (v.duplicates.length || v.also_seen.length || v.duplicate_check) {
            <h3>{{ 'x.disc.duplicates' | t }}</h3>
            <ul class="small">@for (o of v.duplicates; track o.id) { <li><span class="mono">{{ o.id }}</span> {{ o.title }} · {{ o.source }} · {{ o.status }}</li> }
              @for (u of v.also_seen; track $index) { <li>{{ 'x.disc.alsoSeen' | t }}: {{ u.source || u }} @if (u.url) { <a [href]="u.url" target="_blank" rel="noopener noreferrer">↗</a> }</li> }
              @if (v.duplicate_check) { @for (r of v.duplicate_check.reasons; track $index) { <li>{{ v.duplicate_check.verdict }}: {{ r }}</li> } }</ul>
          }
          @if (canMark(v)) {
            <div class="manual-box">
              @if (v.progress.manual) { <b>{{ 'x.wf.manualTitle' | t }}</b><p class="small">{{ 'x.wf.manualText' | t: { p: v.automation.platform, r: v.automation.reason } }}</p> }
              <div class="actions">
                @if (v.url) { <a class="btn primary" [href]="v.url" target="_blank" rel="noopener noreferrer">{{ 'x.wf.openPosting' | t }} ↗</a> }
                <label>{{ 'x.wf.markDate' | t }}<input type="date" [value]="today" [max]="today" #md /></label>
                <input class="grow" [placeholder]="'x.wf.markEvidence' | t" #me />
                <button class="btn" (click)="markSubmitted(v, md.value, me.value)" [disabled]="busy()">{{ 'x.wf.markSubmitted' | t }}</button>
              </div>
              <p class="hint">{{ 'x.wf.markHint' | t }}</p>
            </div>
          }
          @if (!v.application && ['Discovered', 'Verified', 'Shortlisted'].includes(v.status)) {
            <div class="actions mt"><button class="btn primary" (click)="prepare(v.id)" [disabled]="busy()">{{ 'x.disc.prepare' | t }}</button></div>
            <div class="row-form mt"><input class="grow" [placeholder]="'x.disc.dismissReason' | t" #r /><button class="btn" (click)="dismiss(v.id, r.value)" [disabled]="busy()">{{ 'x.disc.dismiss' | t }}</button></div>
          }
        </section>
      }
    </div>
  }`,
})
export class DiscoveryPage implements OnInit {
  protected i18n = inject(I18n);
  private api = inject(Api);
  private auth = inject(Auth);
  private route = inject(ActivatedRoute);
  protected srcCols = ['source', 'run', 'status', 'found', 'new', 'time', 'reason'];
  protected d = signal<any>(null);
  protected sel = signal<any>(null);
  protected error = signal(''); protected msg = signal(''); protected msgErr = signal(false); protected busy = signal(false);
  protected q = signal(''); protected status = signal('open'); protected min = signal('');
  protected stage = signal(''); protected fresh = signal(''); protected view = signal('');
  protected stages = ['new', 'awaiting_evaluation', 'suitable', 'awaiting_review', 'ready', 'submitted', 'rejected_by_user', 'unavailable', 'duplicate', 'below_threshold'];
  protected freshCats = ['very_recent', 'recent', 'older', 'unknown'];
  protected today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  private static VIEW_FUNNEL: Record<string, string> = { discovered_today: 'discovered_today', evaluated_today: 'evaluated_today', suitable: 'suitable', ready_manual: 'ready_manual', awaiting_approval: 'awaiting_approval' };
  private stageRank(v: any) { return ({ ready: 0, awaiting_review: 1, suitable: 1, new: 2, awaiting_evaluation: 2, below_threshold: 3 } as Record<string, number>)[v.progress.stage] ?? 4; }
  private freshRank(v: any) { const c = v.freshness?.category; return c === 'very_recent' ? 0 : c === 'recent' ? 1 : c === 'unknown' ? (v.freshness.updated_recently ? 1.5 : 2) : 3; }
  protected statuses = computed(() => [...new Set<string>((this.d()?.vacancies ?? []).map((v: any) => v.status))].sort());
  protected list = computed(() => {
    const q = this.q().toLowerCase(); const min = Number(this.min() || 0);
    const view = this.view(); const key = DiscoveryPage.VIEW_FUNNEL[view];
    const ids: Set<string> | null = key ? new Set(this.d()?.funnel?.[key] ?? []) : null;
    const st = this.stage(), fr = this.fresh();
    return (this.d()?.vacancies ?? []).filter((v: any) =>
      (ids ? (ids.has(v.id) || (v.progress.application && ids.has(v.progress.application.id))) :
        (st ? true : this.status() === 'open' ? !['submitted', 'rejected_by_user', 'unavailable', 'duplicate'].includes(v.progress.stage) : (!this.status() || v.status === this.status()))) &&
      (!st || v.progress.stage === st) &&
      (!fr || (fr === 'updated_recently' ? v.freshness.updated_recently : v.freshness.category === fr)) &&
      (!q || [v.id, v.company, v.title, v.location].some((x: string) => x?.toLowerCase().includes(q))) && (!min || (v.fit_score ?? -1) >= min))
      .sort((a: any, b: any) => this.stageRank(a) - this.stageRank(b) || this.freshRank(a) - this.freshRank(b) || (b.fit_score ?? -1) - (a.fit_score ?? -1));
  });
  canMark(v: any) { return !['submitted', 'rejected_by_user', 'duplicate'].includes(v.progress.stage) && (!v.progress.application || ['Draft', 'Awaiting approval', 'Approved'].includes(v.progress.application.status)); }
  markSubmitted(v: any, date: string, evidence: string) {
    if (!date || !confirm(this.i18n.t('x.wf.markConfirm', { d: date }))) return;
    const url = v.progress.application ? `/api/applications/${v.progress.application.id}/mark-submitted` : `/api/vacancies/${v.id}/mark-submitted`;
    return this.run(() => this.api.post(url, { date, evidence }), 'x.wf.markDone');
  }
  entries(o: any) { return Object.entries(o) as [string, any][]; }
  fmt(x: any) { return typeof x === 'object' && x ? `${x.score ?? '?'}${x.max != null ? '/' + x.max : ''}${x.note ? ' · ' + x.note : ''}` : String(x); }
  pct(x: any) { const s = typeof x === 'object' && x ? x.score : x; const m = typeof x === 'object' && x?.max ? x.max : 100; return typeof s === 'number' ? Math.max(0, Math.min(100, (s / m) * 100)) : 0; }
  private viewInit = false;
  async ngOnInit() {
    try {
      const d = await this.api.get<any>('/api/discovery'); this.d.set(d);
      if (!this.viewInit) { this.view.set(this.route.snapshot.queryParamMap.get('view') ?? ''); this.viewInit = true; }
      const want = this.route.snapshot.queryParamMap.get('id') ?? this.sel()?.id;
      this.sel.set(d.vacancies.find((v: any) => v.id === want) ?? this.list()[0] ?? null);
    } catch (e: any) { if (e?.status !== 401) this.error.set(e?.message ?? 'error'); }
  }
  private async run(fn: () => Promise<any>, okKey = 'x.set.saved') {
    this.busy.set(true); this.msg.set('');
    try { const r = await this.auth.sensitive(fn); if (r) { this.msg.set(this.i18n.t(okKey)); this.msgErr.set(false); } }
    catch (e: any) { this.msg.set(e?.message ?? 'error'); this.msgErr.set(true); }
    finally { this.busy.set(false); await this.ngOnInit(); }
  }
  prepare(id: string) { return this.run(() => this.api.post(`/api/vacancies/${id}/decide`, { decision: 'approved' })); }
  dismiss(id: string, reason: string) { if (reason.trim()) return this.run(() => this.api.post(`/api/vacancies/${id}/decide`, { decision: 'rejected', reason })); return; }
}
