import { Component, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { I18n, TPipe } from '../i18n/i18n';
import { Api } from '../core/api';
import { Auth } from '../core/auth';

/** One employer contact-research record: what was checked, what was found, and why there is (not yet) an e-mail. */
@Component({
  selector: 'jp-research',
  imports: [TPipe, RouterLink],
  template: `
  <a routerLink="/applications" [queryParams]="{ view: 'emails' }" class="small">← {{ 'x.email.list' | t }}</a>
  @if (error()) { <div class="notice error mt">{{ error() }}</div> }
  @if (d(); as d) {
    <div class="page-head mt"><div><h1>{{ 'x.em.research.title' | t: { id: d.research.research_id } }}</h1>
      <p class="muted">{{ d.research.company }} · <span class="pill" [class.ok]="d.research.status === 'Contact found'" [class.warn]="d.research.status !== 'Contact found'">{{ d.research.status }}</span> · {{ 'x.em.updated' | t }} {{ d.research.updated }}</p></div></div>
    @if (msg()) { <div class="notice error">{{ msg() }}</div> }
    @if (d.research.status !== 'Contact found') { <p class="notice">{{ 'x.em.research.noDraft' | t }}</p> }
    <div class="grid-2">
      <section class="card">
        <dl class="kv">
          <dt>{{ 'x.em.research.site' | t }}</dt><dd>@if (d.research.official_site) { <a [href]="d.research.official_site" target="_blank" rel="noopener noreferrer">{{ d.research.official_site }}</a> } @else { — }</dd>
          <dt>{{ 'x.em.research.careers' | t }}</dt><dd>@if (d.research.careers_url) { <a [href]="d.research.careers_url" target="_blank" rel="noopener noreferrer">{{ d.research.careers_url }}</a> } @else { — }</dd>
          <dt>{{ 'x.em.research.reason' | t }}</dt><dd>{{ d.research.reason || '—' }}</dd>
          <dt>{{ 'x.em.research.alternatives' | t }}</dt><dd class="pre">{{ d.research.alternatives || '—' }}</dd>
          <dt>{{ 'x.em.research.sources' | t }}</dt><dd class="small pre">{{ d.research.sources || '—' }}</dd>
          @if (d.research.draft_ids) { <dt>E-mail</dt><dd>@for (x of split(d.research.draft_ids); track x) { <a [routerLink]="['/emails', x]">{{ x }}</a> } </dd> }
        </dl>
        @if (d.research.status !== 'Discarded') { <div class="actions"><button class="btn danger" (click)="discard()" [disabled]="busy()">{{ 'x.em.del' | t }}</button></div> }
      </section>
      <section class="card">
        <h3>{{ 'x.em.research.apps' | t }}</h3>
        <ul class="list small">@for (a of d.applications; track a.id) { <li><a [routerLink]="['/applications', a.id]">{{ a.id }}</a> · {{ a.title }} · <b>{{ a.status }}</b> @if (a.applied_date) { · {{ a.applied_date }} } {{ a.channel ? '· ' + a.channel : '' }}</li> } @empty { <li class="empty">{{ 'x.em.research.none' | t }}</li> }</ul>
        <h3>{{ 'x.em.research.contacts' | t }}</h3>
        <ul class="list small">@for (c of d.contacts; track c.contact_id) {
          <li><b>{{ c.name }}</b> <span class="mono muted">{{ c.contact_id }}</span> · {{ c.role }} @if (c.contact_purpose) { · <span class="muted">{{ c.contact_purpose }}</span> }
            @if (c.email) { <br />✉ <span class="mono">{{ c.email }}</span> @if (c.email_verification) { <span class="pill" [class.ok]="c.email_verification === 'verified'" [class.warn]="c.email_verification !== 'verified'">{{ (c.email_verification === 'verified' ? 'x.wf.verifiedEmail' : 'x.wf.uncertainEmail') | t }}</span> } }
            @if (c.linkedin_url) { <br /><a [href]="c.linkedin_url" target="_blank" rel="noopener noreferrer">LinkedIn</a> }
            <br /><span class="muted">{{ 'x.wf.source' | t }}: {{ c.info_source }}</span></li>
        } @empty { <li class="empty">{{ 'x.em.research.none' | t }}</li> }</ul>
        <h3>{{ 'x.app.tabs.activity' | t }}</h3>
        <ul class="list small">@for (h of d.history; track $index) { <li>{{ h.timestamp }} · {{ h.by }} · {{ h.action }} <span class="muted">{{ h.details }}</span></li> }</ul>
      </section>
    </div>
  }`,
})
export class ResearchDetailPage {
  protected i18n = inject(I18n);
  private api = inject(Api);
  private auth = inject(Auth);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  protected d = signal<any>(null);
  protected error = signal('');
  protected msg = signal('');
  protected busy = signal(false);
  private id = '';
  constructor() { this.route.paramMap.subscribe((p) => { this.id = p.get('id') ?? ''; this.load(); }); }
  split(s: string) { return String(s || '').split(',').map((x) => x.trim()).filter(Boolean); }
  async load() {
    try { this.d.set(await this.api.get<any>(`/api/research/${this.id}`)); this.error.set(''); }
    catch (e: any) { if (e?.status !== 401) this.error.set(e?.message ?? 'error'); }
  }
  async discard() {
    if (!confirm(this.i18n.t('x.em.delConfirm', { id: this.id }))) return;
    const reason = prompt(this.i18n.t('x.em.delReason')) ?? '';
    this.busy.set(true);
    try { await this.auth.sensitive(() => this.api.post(`/api/research/${this.id}/discard`, { reason })); this.router.navigate(['/applications'], { queryParams: { view: 'emails' } }); }
    catch (e: any) { this.msg.set(e?.message ?? 'error'); }
    finally { this.busy.set(false); }
  }
}
