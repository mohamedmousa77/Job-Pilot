import { Component, OnInit, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { I18n, TPipe } from '../i18n/i18n';
import { Api } from '../core/api';

interface Vacancy { freshness: any; stage: string; reason: string; manual: boolean; id: string; company: string; title: string; location: string | null; work_mode: string | null; contract: string | null; salary: string | null; salary_status: string; fit_score: number | null; fit_reason: string | null; gaps: string | null; source: string | null; url: string | null; verified_date: string | null; }
interface Overview {
  date: string; metrics: Record<string, number>; attention: { type: string; id: string; text: string }[];
  today: Record<string, any> & { events: { at: string; kind: string; who: string; action: string; item: string; details: string }[] };
  opportunities: Vacancy[]; unavailable: string[]; interviews: any[]; chats_running: number; notifications_unread: number;
}
// Command Center (Mohamed, 2026-12-09): the first blocks are only things waiting for him, shown when there is something.
const ACTIONS = ['apps_ready', 'emails_ready', 'emails_to_send', 'to_decide', 'interviews_in_progress', 'attention'];
const SECONDARY = ['submitted_applications', 'emails_sent', 'contact_research_required', 'followups_due', 'recent_replies'];
const METRICS = ['vacancies_discovered', 'vacancies_evaluated', 'suitable_vacancies', 'ready_manual', 'applications_awaiting_approval', 'submitted_applications', 'followups_awaiting_approval', 'contact_research_required', 'emails_sent', 'interviews_in_progress', 'followups_due', 'recent_replies', 'attention'];
// Every figure opens the records it counts.
const LINKS: Record<string, { path: string; q?: Record<string, string> }> = {
  apps_ready: { path: '/applications', q: { group: 'todo' } }, emails_ready: { path: '/emails', q: { filter: 'ready' } }, emails_to_send: { path: '/emails', q: { filter: 'approved' } },
  to_decide: { path: '/discovery' }, open_today: { path: '/discovery', q: { view: 'open_today' } }, others_today: { path: '/discovery', q: { view: 'others_today' } },
  vacancies_discovered: { path: '/discovery', q: { view: 'discovered_today' } }, vacancies_evaluated: { path: '/discovery', q: { view: 'evaluated_today' } },
  suitable_vacancies: { path: '/discovery', q: { view: 'suitable' } }, ready_manual: { path: '/discovery', q: { view: 'ready_manual' } },
  applications_awaiting_approval: { path: '/discovery', q: { view: 'awaiting_approval' } }, submitted_applications: { path: '/applications', q: { view: 'table' } },
  followups_awaiting_approval: { path: '/emails', q: { filter: 'ready' } }, contact_research_required: { path: '/emails', q: { filter: 'research' } }, emails_sent: { path: '/emails', q: { filter: 'sent' } },
  interviews_in_progress: { path: '/applications', q: { view: 'board' } }, followups_due: { path: '/applications', q: { view: 'table' } }, recent_replies: { path: '/applications', q: { view: 'table' } },
};
const TODAY = ['jobs_discovered', 'jobs_evaluated', 'documents_prepared', 'approvals', 'submitted', 'emails_sent', 'emails_received'];

@Component({
  selector: 'jp-command-center',
  imports: [TPipe, RouterLink],
  template: `
  <div class="page-head">
    <div><h1>{{ 'cc.title' | t }}</h1><p class="muted">{{ 'cc.subtitle' | t: { date: i18n.date(data()?.date) } }}</p></div>
    <button type="button" class="btn ghost" (click)="load()" [disabled]="loading()">{{ 'common.retry' | t }}</button>
  </div>
  @if (error()) { <div class="notice error">{{ 'common.error' | t }}: {{ error() }}</div> }
  @if (data(); as d) {
    <h2 class="section-title">{{ 'x.cc3.waiting' | t }}</h2>
    @if (activeActions(d).length) {
    <section class="metrics">
      @for (m of activeActions(d); track m) {
        @if (links[m]; as l) {
          <a class="metric link action" [routerLink]="l.path" [queryParams]="l.q || {}">
            <div class="metric-value">{{ d.metrics[m] }}</div>
            <div class="metric-label">{{ 'x.cc3.m.' + m | t }}</div>
          </a>
        } @else {
          <a class="metric link warn" href="#attention" (click)="$event.preventDefault(); scrollTo('attention')">
            <div class="metric-value">{{ d.metrics[m] }}</div>
            <div class="metric-label">{{ 'x.cc3.m.' + m | t }}</div>
          </a>
        }
      }
    </section>
    } @else { <p class="card empty">{{ 'x.cc3.nothing' | t }}</p> }

    <h2 class="section-title">{{ 'x.cc3.search' | t }}</h2>
    <section class="metrics">
      <a class="metric link" [routerLink]="links['open_today'].path" [queryParams]="links['open_today'].q">
        <div class="metric-value">{{ d.metrics['open_today'] }}</div>
        <div class="metric-label">{{ 'x.cc3.m.open_today' | t }}</div>
        @if (d.metrics['closed_today'] + d.metrics['unconfirmed_today'] > 0) {
          <div class="metric-sub small muted">{{ 'x.cc3.others' | t: { n: d.metrics['closed_today'] + d.metrics['unconfirmed_today'], c: d.metrics['closed_today'], u: d.metrics['unconfirmed_today'] } }}</div>
        }
      </a>
      @if (d.metrics['closed_today'] + d.metrics['unconfirmed_today'] > 0) {
        <a class="metric link subtle-metric" [routerLink]="links['others_today'].path" [queryParams]="links['others_today'].q">
          <div class="metric-value">{{ d.metrics['closed_today'] + d.metrics['unconfirmed_today'] }}</div>
          <div class="metric-label">{{ 'x.cc3.m.others_today' | t }}</div>
        </a>
      }
    </section>
    <div class="chips secondary-metrics">
      @for (m of secondary; track m) {
        @if (links[m]; as l) { <a class="chip" [routerLink]="l.path" [queryParams]="l.q || {}"><b>{{ d.metrics[m] }}</b> {{ 'x.wf.m.' + m | t }}</a> }
      }
    </div>

    <div class="grid-2">
      <section class="card">
        <h2>{{ 'cc.today' | t }}</h2>
        <div class="chips">
          @for (k of today; track k) { <span class="chip"><b>{{ d.today[k] }}</b> {{ 'cc.todayCounts.' + k | t }}</span> }
        </div>
        @if (d.today.events.length) {
          <ul class="timeline">
            @for (e of d.today.events; track $index) {
              <li><span class="time">{{ i18n.time(e.at) }}</span><span class="who">{{ e.who }}</span><span class="what">{{ e.action }} <b>{{ e.item }}</b></span><span class="details">{{ e.details }}</span></li>
            }
          </ul>
        } @else { <p class="empty">{{ 'cc.noEvents' | t }}</p> }
      </section>
      <section class="card" id="attention">
        <h2>{{ 'cc.attention' | t }}</h2>
        @if (d.attention.length) {
          <ul class="list">@for (a of d.attention; track a.id) { <li><span class="pill warn">{{ a.type }}</span> @if (a.id.startsWith('A-')) { <a [routerLink]="['/applications', a.id]"><b>{{ a.id }}</b></a> } @else if (a.id.startsWith('D-')) { <a [routerLink]="['/emails', a.id]"><b>{{ a.id }}</b></a> } @else { <b>{{ a.id }}</b> } {{ a.text }}</li> }</ul>
        } @else { <p class="empty">{{ 'cc.allClear' | t }}</p> }
        <h2 class="mt">{{ 'x.cc2.interviews' | t }}</h2>
        <ul class="list small">@for (iv of d.interviews; track iv.id) { <li class="row"><span><a [routerLink]="['/applications', iv.app_id]">{{ iv.app_id }}</a> · {{ 'x.app.round' | t }} {{ iv.round }} · {{ 'x.app.ivTypes.' + iv.type | t }}</span><b>{{ rome(iv.starts_at) }}</b></li> } @empty { <li class="empty">{{ 'x.cc2.noInterviews' | t }}</li> }</ul>
        <h2 class="mt">{{ 'x.cc2.agents' | t }}</h2>
        <p class="small">@if (d.chats_running) { {{ 'x.cc2.chatsRunning' | t: { n: d.chats_running } }} · } <a routerLink="/agents">{{ 'x.cc2.openAgents' | t }} →</a></p>
      </section>
    </div>

    <section class="card">
      <div class="card-head"><h2>{{ 'cc.opportunities' | t }}</h2><span class="hint" [title]="'cc.scoreHint' | t">ⓘ {{ 'cc.scoreHint' | t }}</span></div>
      @if (d.opportunities.length) {
        <div class="opps">
          @for (v of d.opportunities; track v.id) {
            <article class="opp">
              <div class="opp-head">
                <div><div class="opp-title">{{ v.title }}</div><div class="muted">{{ v.company }} · {{ v.location || ('common.unknown' | t) }}{{ v.work_mode ? ' · ' + v.work_mode : '' }}</div></div>
                @if (v.fit_score !== null) { <span class="score" [title]="'cc.scoreHint' | t">{{ 'cc.score' | t: { n: v.fit_score } }}</span> }
              </div>
              <div class="tags">
                <span class="tag">{{ v.salary ? v.salary : ('cc.salary.' + v.salary_status | t) }}</span>
                <span class="tag">{{ v.contract || ('cc.contractUnknown' | t) }}</span>
                <a class="tag mono" routerLink="/discovery" [queryParams]="{ id: v.id }">{{ v.id }}</a>
                <span class="tag" [class.fresh]="v.freshness.category === 'very_recent' || v.freshness.category === 'recent'">{{ 'x.wf.fresh.' + v.freshness.category | t }}</span>
                @if (v.manual) { <span class="tag">{{ 'x.wf.manual' | t }}</span> }
              </div>
              <p class="small muted">{{ 'x.wf.published' | t }}: {{ v.freshness.published || ('x.wf.unknownPub' | t) }}@if (v.freshness.updated) { · {{ 'x.wf.updated' | t }}: {{ v.freshness.updated }} }</p>
              <p class="small"><b>{{ 'x.wf.stage.' + v.stage | t }}</b>: {{ v.reason }}</p>
              @if (v.fit_reason) { <p class="reason">{{ v.fit_reason }}</p> }
              <div class="opp-foot"><span class="muted">{{ 'common.source' | t }}: {{ v.source || ('common.unknown' | t) }}</span>
                @if (v.url) { <a [href]="v.url" target="_blank" rel="noopener noreferrer">{{ 'common.open' | t }} ↗</a> }</div>
            </article>
          }
        </div>
      } @else { <p class="empty">{{ 'cc.noOpportunities' | t }}</p> }
    </section>

    @if (d.unavailable.length) {
    <section class="card subtle">
      <h2>{{ 'cc.unavailableTitle' | t }}</h2>
      <ul class="list small">@for (u of d.unavailable; track u) { <li>{{ u }}</li> }</ul>
    </section>
    }
  } @else if (loading()) { <p class="muted">{{ 'common.loading' | t }}</p> }
  `,
})
export class CommandCenterPage implements OnInit {
  protected i18n = inject(I18n);
  private api = inject(Api);
  protected metrics = METRICS;
  protected secondary = SECONDARY;
  activeActions(d: Overview) { return ACTIONS.filter((m) => (d.metrics[m] ?? 0) > 0); }
  scrollTo(id: string) { document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  protected links = LINKS;
  protected today = TODAY;
  protected data = signal<Overview | null>(null);
  protected loading = signal(false);
  protected error = signal('');
  ngOnInit() { this.load(); }
  rome(iso: string) { return new Date(iso).toLocaleString(this.i18n.locale(), { timeZone: 'Europe/Rome', weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); }
  async load() {
    this.loading.set(true); this.error.set('');
    try { this.data.set(await this.api.get<Overview>('/api/overview')); }
    catch (e: any) { if (e?.status !== 401) this.error.set(e?.message ?? ''); }
    finally { this.loading.set(false); }
  }
}
