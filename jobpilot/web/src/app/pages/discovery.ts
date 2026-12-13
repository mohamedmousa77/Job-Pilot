import { Component, OnDestroy, OnInit, computed, effect, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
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
      <div class="row collapse-head">
        <button type="button" class="btn ghost collapse-toggle" (click)="toggleSources()" [attr.aria-expanded]="sourcesOpen()" aria-controls="disc-sources">
          <span class="chev" [class.open]="sourcesOpen()" aria-hidden="true">▸</span> <h2 class="inline">{{ 'x.disc.sources' | t }}</h2>
        </button>
        <span class="muted small">{{ 'x.disc.sourcesSummary' | t: { n: d.sources.length, bad: badSources() } }}</span>
      </div>
      @if (sourcesOpen()) { <div id="disc-sources">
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
      </div> }
    </section>
    <div class="seg" role="tablist">
      @for (tb of tabs; track tb) { <button role="tab" [class.on]="tab() === tb" [attr.aria-selected]="tab() === tb" (click)="setTab(tb)">{{ 'x.disc.tabs.' + tb | t: { n: lowFit } }} ({{ tabCount(tb) }})</button> }
    </div>
    @if (tab() === 'decide') { <p class="hint">{{ 'x.disc.tabHint' | t }} <a routerLink="/applications">{{ 'x.disc.tabHintLink' | t }}</a>.</p> }
    <div class="filters card">
      <input class="grow" type="search" [placeholder]="'common.search' | t" [value]="q()" (input)="q.set($any($event.target).value)" />
      <label>{{ 'x.disc.status' | t }}<select [value]="status()" (change)="status.set($any($event.target).value)"><option value="">{{ 'x.disc.statusAll' | t }}</option>@for (s of statuses(); track s) { <option [value]="s">{{ s }}</option> }</select></label>
      <label>{{ 'x.disc.minScore' | t }}<input type="number" class="narrow" [value]="min()" (input)="min.set($any($event.target).value)" /></label>
      <label>{{ 'x.wf.stageLabel' | t }}<select [value]="stage()" (change)="stage.set($any($event.target).value)"><option value="">{{ 'x.disc.statusAll' | t }}</option>@for (s of stages; track s) { <option [value]="s">{{ 'x.wf.stage.' + s | t }} ({{ d.funnel.by_stage[s] }})</option> }</select></label>
      <label>{{ 'x.wf.freshLabel' | t }}<select [value]="fresh()" (change)="fresh.set($any($event.target).value)"><option value="">{{ 'x.disc.statusAll' | t }}</option>@for (s of freshCats; track s) { <option [value]="s">{{ 'x.wf.fresh.' + s | t }}</option> }<option value="updated_recently">{{ 'x.wf.fresh.updatedRecently' | t }}</option></select></label>
    </div>
    @if (view()) { <p class="notice">{{ 'x.wf.view' | t }}: <b>{{ 'x.wf.views.' + view() | t }}</b> ({{ list().length }}) · <a href="" (click)="$event.preventDefault(); view.set('')">{{ 'x.wf.clearView' | t }}</a>@if (hiddenDone()) { <br /><span class="small muted">{{ 'x.disc.handledHidden' | t: { n: hiddenDone() } }}</span> }</p> }
    <div class="split">
      <section class="card list-pane">
        <ul class="list">@for (v of list(); track v.id) {
          <li class="pick" [class.on]="sel()?.id === v.id" (click)="sel.set(v)"><div class="row"><b>{{ v.title }}</b>@if (v.fit_score != null) { <span class="score">{{ v.fit_score }}</span> }</div>
            <div class="small muted">{{ v.company }} · {{ v.location || '—' }} · {{ v.source || '—' }}@if (v.stale) { · <span class="warn-text">{{ 'x.disc.stale' | t }}</span> }</div>
            <div class="small"><span class="stage-pill">{{ 'x.wf.stage.' + v.progress.stage | t }}</span>@if (v.application) { · <span class="pill subtle">{{ 'x.disc.inApps' | t }} {{ v.application.id }}</span> }@if (v.progress.stage === 'rejected_by_user') { · <span class="muted">{{ 'x.disc.removedNote' | t }}</span> } · {{ 'x.wf.fresh.' + v.freshness.category | t }}@if (v.freshness.category === 'unknown' && v.freshness.updated) { · {{ 'x.wf.updated' | t }} {{ v.freshness.updated }} }</div></li>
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
                <input class="grow" type="url" [placeholder]="'x.em.li.optional' | t" #mli [attr.aria-label]="'x.em.li.url' | t" />
                <button class="btn" (click)="markSubmitted(v, md.value, me.value, mli.value)" [disabled]="busy()">{{ 'x.wf.markSubmitted' | t }}</button>
              </div>
              <p class="hint">{{ 'x.wf.markHint' | t }}</p>
            </div>
          }
          @if (!v.application && v.status === 'Approved') {
            <div class="card sub mt" aria-live="polite">
              @switch (prep()?.state) {
                @case ('failed') { <p class="notice error">{{ 'x.disc.prep.failed' | t }} {{ prep()?.error }}</p> }
                @case ('not_started') { <p class="notice error">{{ 'x.disc.prep.notStarted' | t }}</p> }
                @case ('ready') { <p class="notice">{{ 'x.disc.prep.ready' | t }}</p> }
                @default { <p><span class="spinner" aria-hidden="true"></span> <b>{{ 'x.disc.prep.running' | t }}</b></p><p class="hint">{{ 'x.disc.prep.hint' | t }}</p> }
              }
              @if (['failed', 'not_started'].includes(prep()?.state)) { <button class="btn" (click)="retryPrepare(v.id)" [disabled]="busy()">{{ 'x.disc.prep.retry' | t }}</button> }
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
export class DiscoveryPage implements OnInit, OnDestroy {
  protected i18n = inject(I18n);
  private api = inject(Api);
  private auth = inject(Auth);
  private route = inject(ActivatedRoute);
  protected srcCols = ['source', 'run', 'status', 'found', 'new', 'time', 'reason'];
  protected d = signal<any>(null);
  protected sel = signal<any>(null);
  // "Prepare application" follow-through (Mohamed, 2026-12-08): wait for the Application Manager, then open the application.
  private router = inject(Router);
  protected prep = signal<any>(null);
  private prepTimer: any = null; private prepFor = '';
  private prepEffect = effect(() => { const v = this.sel(); if (v && v.status === 'Approved' && !v.application) this.watchPrep(v.id); else this.stopPrep(); });
  private stopPrep() { if (this.prepTimer) clearInterval(this.prepTimer); this.prepTimer = null; this.prepFor = ''; }
  private watchPrep(id: string) {
    if (this.prepFor === id) return;
    this.stopPrep(); this.prepFor = id; this.prep.set(null);
    const check = async () => {
      try {
        const s = await this.api.get<any>(`/api/vacancies/${id}/prepare-status`);
        if (this.prepFor !== id) return;
        this.prep.set(s);
        if (s.state === 'ready' && s.app_id) { this.stopPrep(); this.router.navigate(['/applications', s.app_id], { queryParams: { tab: 'documents', open: 'cover-letter' } }); }
        else if (['failed', 'not_started'].includes(s.state)) this.stopPrep();
      } catch { /* keep polling */ }
    };
    check(); this.prepTimer = setInterval(check, 8000);
  }
  ngOnDestroy() { this.stopPrep(); }
  retryPrepare(id: string) {
    return this.run(() => this.api.post(`/api/vacancies/${id}/prepare`, {})).then(() => { this.prepFor = ''; this.watchPrep(id); });
  }
  protected error = signal(''); protected msg = signal(''); protected msgErr = signal(false); protected busy = signal(false);
  protected q = signal(''); protected status = signal(''); protected min = signal('');
  // Job Discovery tabs (Mohamed, 2026-12-08): only what needs his decision by default; prepared/submitted ones live in Applications.
  protected readonly lowFit = 50;
  protected tabs = ['decide', 'lowfit', 'removed', 'all'] as const;
  protected tab = signal<'decide' | 'lowfit' | 'removed' | 'all'>('decide');
  private static CLOSED = ['submitted', 'rejected_by_user', 'unavailable', 'duplicate'];
  private inTab(v: any, tb: string) {
    const closed = DiscoveryPage.CLOSED.includes(v.progress.stage);
    const low = v.fit_score != null && v.fit_score < this.lowFit;
    switch (tb) {
      case 'decide': return !v.application && !closed && !low;
      case 'lowfit': return !v.application && !closed && low;
      case 'removed': return !v.application && closed;
      default: return true;
    }
  }
  tabCount(tb: string) { return (this.d()?.vacancies ?? []).filter((v: any) => this.inTab(v, tb)).length; }
  setTab(tb: any) { this.tab.set(tb); const l = this.list(); if (!l.some((v: any) => v.id === this.sel()?.id)) this.sel.set(l[0] ?? null); }
  protected sourcesOpen = signal(localStorage.getItem('jobpilot.discSourcesOpen') === '1');
  toggleSources() { const o = !this.sourcesOpen(); this.sourcesOpen.set(o); localStorage.setItem('jobpilot.discSourcesOpen', o ? '1' : '0'); }
  badSources() { return (this.d()?.sources ?? []).filter((s: any) => s.status !== 'ok').length; }
  protected stage = signal(''); protected fresh = signal(''); protected view = signal('');
  protected stages = ['new', 'awaiting_evaluation', 'suitable', 'awaiting_review', 'ready', 'submitted', 'rejected_by_user', 'unavailable', 'duplicate', 'below_threshold'];
  protected freshCats = ['very_recent', 'recent', 'older', 'unknown'];
  protected today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  private static VIEW_FUNNEL: Record<string, string> = { discovered_today: 'discovered_today', evaluated_today: 'evaluated_today', suitable: 'suitable', ready_manual: 'ready_manual', awaiting_approval: 'awaiting_approval', open_today: 'open_today', others_today: 'others_today' };
  // 2026-12-09: in the vacancy views opened from the Command Center, vacancies already handled disappear too
  private static HIDE_DONE = ['open_today', 'others_today', 'discovered_today', 'evaluated_today', 'suitable'];
  private handled(v: any) { return !!v.application || ['submitted', 'rejected_by_user'].includes(v.progress.stage); }
  protected hiddenDone = computed(() => { const key = DiscoveryPage.VIEW_FUNNEL[this.view()]; if (!key || !DiscoveryPage.HIDE_DONE.includes(this.view())) return 0; return (this.d()?.vacancies ?? []).filter((v: any) => this.handled(v) && v.discovered_date === this.today).length; });
  private stageRank(v: any) { return ({ ready: 0, awaiting_review: 1, suitable: 1, new: 2, awaiting_evaluation: 2, below_threshold: 3 } as Record<string, number>)[v.progress.stage] ?? 4; }
  private freshRank(v: any) { const c = v.freshness?.category; return c === 'very_recent' ? 0 : c === 'recent' ? 1 : c === 'unknown' ? (v.freshness.updated_recently ? 1.5 : 2) : 3; }
  protected statuses = computed(() => [...new Set<string>((this.d()?.vacancies ?? []).map((v: any) => v.status))].sort());
  protected list = computed(() => {
    const q = this.q().toLowerCase(); const min = Number(this.min() || 0);
    const view = this.view(); const key = DiscoveryPage.VIEW_FUNNEL[view];
    const ids: Set<string> | null = key ? new Set(this.d()?.funnel?.[key] ?? []) : null;
    const st = this.stage(), fr = this.fresh();
    return (this.d()?.vacancies ?? []).filter((v: any) =>
      (ids ? (ids.has(v.id) || (v.progress.application && ids.has(v.progress.application.id))) : true) &&
      (ids ? !(DiscoveryPage.HIDE_DONE.includes(view) && this.handled(v)) : this.inTab(v, this.tab())) &&
      (!this.status() || v.status === this.status()) &&
      (!st || v.progress.stage === st) &&
      (!fr || (fr === 'updated_recently' ? v.freshness.updated_recently : v.freshness.category === fr)) &&
      (!q || [v.id, v.company, v.title, v.location].some((x: string) => x?.toLowerCase().includes(q))) && (!min || (v.fit_score ?? -1) >= min))
      .sort((a: any, b: any) => this.stageRank(a) - this.stageRank(b) || this.freshRank(a) - this.freshRank(b) || (b.fit_score ?? -1) - (a.fit_score ?? -1));
  });
  canMark(v: any) { return !['submitted', 'rejected_by_user', 'duplicate'].includes(v.progress.stage) && (!v.progress.application || ['Draft', 'Awaiting approval', 'Approved'].includes(v.progress.application.status)); }
  markSubmitted(v: any, date: string, evidence: string, li = '') {
    if (!date || !confirm(this.i18n.t('x.wf.markConfirm', { d: date }))) return;
    const url = v.progress.application ? `/api/applications/${v.progress.application.id}/mark-submitted` : `/api/vacancies/${v.id}/mark-submitted`;
    if (!li.trim()) return this.run(() => this.api.post(url, { date, evidence }), 'x.wf.markDone');
    // 2026-12-12: recruiter's LinkedIn pasted -> the follow-up message is prepared at once and opened for review
    return this.run(async () => { const r: any = await this.api.post(url, { date, evidence }); await this.api.post(`/api/applications/${r.app.app_id}/linkedin-message`, { url: li.trim() }); return r; }, 'x.em.li.markDoneLi');
  }
  entries(o: any) { return Object.entries(o) as [string, any][]; }
  fmt(x: any) { return typeof x === 'object' && x ? `${x.score ?? '?'}${x.max != null ? '/' + x.max : ''}${x.note ? ' · ' + x.note : ''}` : String(x); }
  pct(x: any) { const s = typeof x === 'object' && x ? x.score : x; const m = typeof x === 'object' && x?.max ? x.max : 100; return typeof s === 'number' ? Math.max(0, Math.min(100, (s / m) * 100)) : 0; }
  private viewInit = false; private selInit = false;
  async ngOnInit() {
    try {
      const d = await this.api.get<any>('/api/discovery'); this.d.set(d);
      if (!this.viewInit) { this.view.set(this.route.snapshot.queryParamMap.get('view') ?? ''); this.viewInit = true; }
      const first = !this.selInit; this.selInit = true;
      const qid = first ? this.route.snapshot.queryParamMap.get('id') : null;
      if (qid) { const v = d.vacancies.find((x: any) => x.id === qid); if (v && !this.inTab(v, this.tab())) this.tab.set(this.tabs.find(tb => tb !== 'all' && this.inTab(v, tb)) ?? 'all'); }
      const want = qid ?? this.sel()?.id;
      const inList = this.list().find((v: any) => v.id === want);
      this.sel.set(inList ?? (qid ? d.vacancies.find((v: any) => v.id === qid) : null) ?? this.list()[0] ?? null);
    } catch (e: any) { if (e?.status !== 401) this.error.set(e?.message ?? 'error'); }
  }
  private async run(fn: () => Promise<any>, okKey = 'x.set.saved') {
    this.busy.set(true); this.msg.set('');
    try { const r = await this.auth.sensitive(fn); if (r) { this.msg.set(this.i18n.t(okKey)); this.msgErr.set(false); } }
    catch (e: any) { this.msg.set(e?.message ?? 'error'); this.msgErr.set(true); }
    finally { this.busy.set(false); await this.ngOnInit(); }
  }
  async prepare(id: string) {
    this.busy.set(true); this.msg.set('');
    try {
      const r: any = await this.auth.sensitive(() => this.api.post(`/api/vacancies/${id}/decide`, { decision: 'approved' }));
      if (r) { this.msg.set(r.prepare?.started ? this.i18n.t('x.disc.prepareStarted') : this.i18n.t('x.disc.prepareQueued', { e: r.prepare?.error ?? '-' })); this.msgErr.set(false); }
    } catch (e: any) { this.msg.set(e?.message ?? 'error'); this.msgErr.set(true); }
    finally { this.busy.set(false); await this.ngOnInit(); }
  }
  dismiss(id: string, reason: string) { if (reason.trim()) return this.run(() => this.api.post(`/api/vacancies/${id}/decide`, { decision: 'rejected', reason }), 'x.disc.dismissed'); return; }
}
