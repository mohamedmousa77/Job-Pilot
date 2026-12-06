import { Component, OnDestroy, OnInit, inject, signal } from '@angular/core';
import { I18n, TPipe } from '../i18n/i18n';
import { Api } from '../core/api';
import { ChatBox } from '../shared/chat';

@Component({
  selector: 'jp-agents',
  imports: [TPipe, ChatBox],
  template: `
  <div class="page-head"><div><h1>{{ 'x.agents.title' | t }}</h1><p class="muted">{{ 'x.agents.subtitle' | t }}</p></div>
    <button class="btn ghost" (click)="load()">{{ 'common.retry' | t }}</button></div>
  @if (error()) { <div class="notice error">{{ error() }}</div> }
  @if (msg()) { <div class="notice">{{ msg() }}</div> }

  <div class="agent-grid">
    @for (a of agents(); track a.name) {
      <section class="card agent" [class.on]="sel() === a.name" (click)="sel.set(a.name)">
        <div class="row"><b>{{ a.name }}</b><span class="pill" [class.ok]="a.status !== 'idle'" [class.subtle]="a.status === 'idle'">{{ 'x.agents.status.' + a.status | t }}</span></div>
        <p class="small muted clamp">{{ a.description }}</p>
        <dl class="kv small">
          <dt>{{ 'x.agents.current' | t }}</dt><dd>{{ a.current ? a.current.task_id + ' ' + (a.current.description || a.current.type || '') : (a.running_task || '—') }}</dd>
          <dt>{{ 'x.agents.next' | t }}</dt><dd>{{ a.next_run ? when(a.next_run) : '—' }}</dd>
          <dt>{{ 'x.agents.last' | t }}</dt><dd>@if (a.last_run) { {{ when(a.last_run.started) }} · {{ 'x.agents.result.' + a.last_run.status | t }} } @else { — }</dd>
        </dl>
        @if (a.errors.length) { <p class="small error">{{ 'x.agents.errors' | t }}: {{ a.errors.length }}</p> }
      </section>
    }
  </div>

  @if (current(); as a) {
    <div class="grid-2">
      <section class="card">
        <div class="row"><h2>{{ 'x.agents.chat' | t }}: {{ a.name }}</h2><button class="btn small" (click)="openHerdr(a.herdr_template)">{{ 'x.agents.openHerdr' | t }}</button></div>
        <jp-chat [agent]="a.name" />
      </section>
      <section class="card">
        <h2>{{ 'x.agents.history' | t }}</h2>
        <ul class="list small">@for (h of a.history; track h.task_id) { <li>{{ h.task_id }} · {{ h.type || '' }} · <span class="pill subtle">{{ h.status }}</span> {{ h.claimed_at || '' }} <div class="muted">{{ h.description || h.result || '' }}</div></li> } @empty { <li class="empty">{{ 'common.none' | t }}</li> }</ul>
        @if (a.errors.length) { <h3>{{ 'x.agents.errors' | t }}</h3><ul class="list small">@for (e of a.errors; track e.task_id) { <li class="error">{{ e.task_id }} {{ e.result || e.description }}</li> }</ul> }
        <h3>{{ 'x.agents.tools' | t }}</h3><p class="small mono">{{ a.tools || '—' }}</p><p class="small muted mono">{{ a.file }}</p>
      </section>
    </div>
  }

  <section class="card">
    <h2>{{ 'x.agents.tasks' | t }}</h2>
    <table class="compact"><thead><tr><th>Task</th><th>{{ 'x.app.status' | t }}</th><th>{{ 'x.agents.last' | t }}</th><th>{{ 'x.agents.next' | t }}</th><th></th></tr></thead><tbody>
      @for (t of tasks(); track t.name) {
        <tr><td><b>{{ t.name }}</b><div class="small muted">{{ (t.agents || []).join(', ') }}</div></td><td>{{ t.state }}</td><td>{{ t.last_run ? when(t.last_run) : '—' }} · {{ t.last_result_text || '—' }}</td><td>{{ t.next_run ? when(t.next_run) : '—' }}</td>
          <td>@if (t.task) { <button class="btn small" (click)="runNow(t.name)" [disabled]="t.state === 'Running'">{{ 'x.agents.runNow' | t }}</button> }</td></tr>
      }
    </tbody></table>
    <p class="hint">{{ 'x.set.scheduleNote' | t }}</p>
  </section>

  <div class="grid-2">
    <section class="card">
      <h2>{{ 'x.agents.runs' | t }}</h2>
      <ul class="list small">@for (r of runs(); track r.file) {
        <li class="row"><span>{{ when(r.started) }} · <b>{{ r.task }}</b> · <span class="pill" [class.ok]="r.status === 'success'" [class.warn]="r.status !== 'success'">{{ 'x.agents.result.' + r.status | t }}</span></span><button class="btn small" (click)="showLog(r.file)">{{ 'x.agents.log' | t }}</button></li>
      } @empty { <li class="empty">{{ 'common.none' | t }}</li> }</ul>
    </section>
    <section class="card">
      <h2>{{ 'x.agents.usage' | t: { d: 30 } }}</h2>
      @if (usage(); as u) {
        @if (u.available) {
          <dl class="kv"><dt>{{ 'x.agents.sessions' | t }}</dt><dd>{{ u.sessions.length }}</dd><dt>{{ 'x.agents.tokensIn' | t }}</dt><dd>{{ n(u.totals.input) }}</dd><dt>{{ 'x.agents.tokensOut' | t }}</dt><dd>{{ n(u.totals.output) }}</dd><dt>{{ 'x.agents.cacheRead' | t }}</dt><dd>{{ n(u.totals.cache_read) }}</dd></dl>
          <p class="hint">{{ u.source }}</p>
        } @else { <p class="empty">{{ 'common.notAvailable' | t }}</p> }
      }
      <h2 class="mt">{{ 'x.agents.herdr' | t }}</h2>
      @if (herdr(); as h) {
        @if (!h.available) { <p class="hint">{{ h.error }}</p> }
        <ul class="list small">@for (t of h.terminals; track $index) { <li>{{ t.name || t.id }} · {{ t.state }} · <span class="mono">{{ t.template || '' }}</span></li> } @empty { <li class="empty">{{ 'x.agents.noHerdr' | t }}</li> }</ul>
      }
    </section>
  </div>
  @if (log(); as l) { <section class="card"><div class="row"><h2 class="mono">{{ l.file }}</h2><button class="btn small" (click)="log.set(null)">×</button></div><pre class="log">{{ l.text }}</pre></section> }`,
})
export class AgentsPage implements OnInit, OnDestroy {
  protected i18n = inject(I18n);
  private api = inject(Api);
  protected agents = signal<any[]>([]);
  protected tasks = signal<any[]>([]);
  protected runs = signal<any[]>([]);
  protected usage = signal<any>(null);
  protected herdr = signal<any>(null);
  protected log = signal<any>(null);
  protected sel = signal('orchestrator');
  protected error = signal(''); protected msg = signal('');
  private timer: any;
  current() { return this.agents().find((a) => a.name === this.sel()) ?? null; }
  n(x: number) { return x.toLocaleString(this.i18n.locale()); }
  when(s: string) { return `${this.i18n.date(s)} ${this.i18n.time(s)}`; }
  async ngOnInit() { await this.load(); this.timer = setInterval(() => this.load(true), 30000); }
  ngOnDestroy() { clearInterval(this.timer); }
  async load(quiet = false) {
    try {
      const [a, r] = await Promise.all([this.api.get<any>('/api/agents'), this.api.get<any>('/api/agents/runs')]);
      this.agents.set(a.agents); this.tasks.set(a.tasks); this.runs.set(r.runs);
      if (!quiet) { this.api.get<any>('/api/agents/usage?days=30').then((u) => this.usage.set(u)); this.api.get<any>('/api/agents/herdr').then((h) => this.herdr.set(h)); }
      this.error.set('');
    } catch (e: any) { if (e?.status !== 401) this.error.set(e?.message ?? 'error'); }
  }
  async runNow(name: string) {
    if (!confirm(this.i18n.t('x.agents.runConfirm', { n: name }))) return;
    try { const r = await this.api.post<any>(`/api/agents/tasks/${name}/run`); this.msg.set(`${this.i18n.t('x.agents.started')} ${r.note ?? ''}`); setTimeout(() => this.load(true), 3000); }
    catch (e: any) { this.error.set(e?.message ?? 'error'); }
  }
  async showLog(file: string) { this.log.set(await this.api.get(`/api/agents/run-log?file=${encodeURIComponent(file)}`)); }
  async openHerdr(t: string) { try { const r = await this.api.post<any>(`/api/agents/herdr/${t}/open`); this.msg.set(r.output || 'ok'); } catch (e: any) { this.error.set(e?.message ?? 'error'); } }
}
