import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { I18n, TPipe } from '../i18n/i18n';
import { Api } from '../core/api';

const TOTALS = ['submitted', 'interviews', 'offers', 'rejections', 'no_response', 'awaiting_reply', 'declined_by_you'];
const RATES = ['response_rate', 'success_rate', 'rejection_rate'];
const GCOLS = ['key', 'submitted', 'responses', 'positive', 'interviews', 'rejections', 'response_rate', 'positive_rate'];

@Component({
  selector: 'jp-statistics',
  imports: [TPipe],
  template: `
  <div class="page-head"><div><h1>{{ 'x.stats.title' | t }}</h1><p class="muted">{{ 'x.stats.subtitle' | t }}</p></div></div>
  <div class="filters card">
    <label>{{ 'common.from' | t }}<input type="date" [value]="from()" (change)="from.set($any($event.target).value); load()" /></label>
    <label>{{ 'common.to' | t }}<input type="date" [value]="to()" (change)="to.set($any($event.target).value); load()" /></label>
    <button class="btn ghost" (click)="from.set(''); to.set(''); load()">{{ 'common.clear' | t }}</button>
  </div>
  @if (error()) { <div class="notice error">{{ error() }}</div> }
  @if (s(); as s) {
    <section class="metrics">
      @for (k of totals; track k) { <div class="metric"><div class="metric-value">{{ s.totals[k] }}</div><div class="metric-label">{{ 'x.stats.totals.' + k | t }}</div></div> }
      @for (k of rates; track k) { <div class="metric" [title]="s.rates.definitions[k]"><div class="metric-value">{{ s.rates[k] == null ? '—' : s.rates[k] + '%' }}</div><div class="metric-label">{{ 'x.stats.rates.' + k | t }}</div><div class="hint">{{ s.rates.definitions[k] }}</div></div> }
      <div class="metric"><div class="metric-value">{{ s.response_time.average_days ?? '—' }}</div><div class="metric-label">{{ 'x.stats.responseTime' | t }}</div><div class="hint">{{ s.response_time.average_days != null ? ('x.stats.days' | t: { n: s.response_time.average_days, m: s.response_time.measured }) : s.response_time.note }}</div></div>
    </section>

    <section class="card">
      <div class="card-head"><h2>{{ 'x.stats.byMonth' | t }}</h2><button class="btn small ghost" (click)="asTable.set(!asTable())">{{ (asTable() ? 'x.stats.chart' : 'x.stats.table') | t }}</button></div>
      @if (!s.by_month.length) { <p class="empty">{{ 'x.stats.noData' | t }}</p> }
      @else if (asTable()) {
        <table class="compact"><thead><tr><th>{{ 'x.stats.cols.month' | t }}</th><th>{{ 'x.stats.cols.submitted' | t }}</th></tr></thead><tbody>@for (m of s.by_month; track m.month) { <tr><td>{{ monthLabel(m.month) }}</td><td>{{ m.submitted }}</td></tr> }</tbody></table>
      } @else {
        <div class="vchart" role="img" [attr.aria-label]="'x.stats.byMonth' | t">
          <div class="vchart-grid"><span>{{ max() }}</span><span>{{ half() }}</span><span>0</span></div>
          <div class="vchart-bars">
            @for (m of s.by_month; track m.month) {
              <div class="vcol" tabindex="0" [title]="monthLabel(m.month) + ': ' + m.submitted">
                <span class="vval">{{ m.submitted }}</span>
                <span class="vbar" [style.height.%]="(m.submitted / max()) * 100"></span>
                <span class="vlab">{{ monthShort(m.month) }}</span>
              </div>
            }
          </div>
        </div>
      }
    </section>

    @for (g of groups; track g.key) {
      <section class="card">
        <h2>{{ g.label | t }}</h2>
        <div class="table-scroll"><table class="compact">
          <thead><tr>@for (c of gcols; track c) { <th>{{ 'x.stats.cols.' + c | t }}</th> }</tr></thead>
          <tbody>@for (r of s[g.key]; track r.key) { <tr>@for (c of gcols; track c) { <td>{{ c.endsWith('rate') ? (r[c] == null ? '—' : r[c] + '%') : r[c] }}</td> }</tr> } @empty { <tr><td class="empty">{{ 'x.stats.noData' | t }}</td></tr> }</tbody>
        </table></div>
      </section>
    }

    <section class="card subtle">
      <h2>{{ 'x.stats.missing' | t }}</h2>
      <ul class="small">
        @if (s.missing.submitted_without_date) { <li>{{ 'x.stats.noDate' | t: { n: s.missing.submitted_without_date } }}</li> }
        <li>CV: {{ s.missing.without_cv_version }} · {{ 'apps.cols.source' | t }}: {{ s.missing.without_source }} → "(not recorded)"</li>
      </ul>
    </section>
  }`,
})
export class StatisticsPage implements OnInit {
  protected i18n = inject(I18n);
  private api = inject(Api);
  protected totals = TOTALS; protected rates = RATES; protected gcols = GCOLS;
  protected groups = [{ key: 'by_source', label: 'x.stats.bySource' }, { key: 'by_cv', label: 'x.stats.byCv' }];
  protected s = signal<any>(null);
  protected error = signal('');
  protected from = signal(''); protected to = signal('');
  protected asTable = signal(false);
  protected max = computed(() => { const m = Math.max(1, ...(this.s()?.by_month ?? []).map((x: any) => x.submitted)); return Math.ceil(m / 2) * 2; });
  protected half = computed(() => this.max() / 2);
  monthLabel(m: string) { return new Date(m + '-15').toLocaleDateString(this.i18n.locale(), { month: 'long', year: 'numeric' }); }
  monthShort(m: string) { return new Date(m + '-15').toLocaleDateString(this.i18n.locale(), { month: 'short', year: '2-digit' }); }
  ngOnInit() { this.load(); }
  async load() {
    const q = new URLSearchParams(); if (this.from()) q.set('from', this.from()); if (this.to()) q.set('to', this.to());
    try { this.s.set(await this.api.get(`/api/statistics?${q}`)); this.error.set(''); } catch (e: any) { if (e?.status !== 401) this.error.set(e?.message ?? 'error'); }
  }
}
