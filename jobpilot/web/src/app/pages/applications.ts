import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { I18n, TPipe } from '../i18n/i18n';
import { Api } from '../core/api';

interface App { id: string; company: string; title: string; location: string | null; work_mode: string | null; source: string | null; url: string | null; applied_date: string | null; date_confidence: string | null; status: string; column: string; badge: string | null; fit_score: number | null; contract: string | null; next_action: string | null; next_action_date: string | null; notes: string | null; }
interface Card { id: string; company: string; title: string; column: string; badge: string | null; status: string; fit_score: number | null; app: boolean; }
type SortKey = 'id' | 'company' | 'title' | 'status' | 'applied_date' | 'source' | 'fit_score';
type View = 'table' | 'board' | 'emails';
const COLUMNS = ['new', 'under_review', 'preparing', 'awaiting_approval', 'approved', 'submitted', 'replied', 'interview', 'offer', 'rejected', 'withdrawn'];
const SUBMITTED = ['Applied', 'No response', 'Acknowledged', 'Screening', 'Assessment', 'Interview', 'Offer', 'Accepted', 'Rejected', 'Withdrawn'];
// Columns a submitted application may be dragged to, and the tracker statuses each stands for. Never Approved or Submitted.
const DROP: Record<string, string[]> = { submitted: ['No response'], replied: ['Acknowledged', 'Screening', 'Assessment'], interview: ['Interview'], offer: ['Offer', 'Accepted'], rejected: ['Rejected'], withdrawn: ['Withdrawn', 'Closed - project on hold'] };
const VIEW_KEY = 'jobpilot.appsView';
// Quick groups (Mohamed, 2026-12-08): prepared applications waiting for him are always visible and listed first.
const TODO = ['Draft', 'Awaiting approval', 'Approved'];
const CLOSED = ['Accepted', 'Rejected', 'Withdrawn', 'Declined by Mohamed', 'No response', 'Closed - project on hold', 'Closed before applying'];
type Quick = 'all' | 'todo' | 'active' | 'closed';
function inQuick(status: string, g: Quick): boolean {
  if (g === 'todo') return TODO.includes(status);
  if (g === 'closed') return CLOSED.includes(status);
  if (g === 'active') return !TODO.includes(status) && !CLOSED.includes(status);
  return true;
}
// E-mail workflow filters (Mohamed, 2026-12-06). Rows are e-mail drafts and contact-research records.
const MAIL_FILTERS = ['all', 'ready', 'scheduled', 'missing', 'research', 'blocked', 'approved', 'sent', 'hidden'];
const HIDDEN = ['discarded', 'superseded', 'rejected'];
function inMailFilter(e: any, f: string): boolean {
  switch (f) {
    case 'all': return !HIDDEN.includes(e.state);
    case 'ready': return e.type === 'email' && e.state === 'ready';
    case 'missing': return e.type === 'email' && !e.recipient && !HIDDEN.includes(e.state) && e.state !== 'sent';
    case 'research': return e.type === 'research' && ['research_required', 'research_in_progress'].includes(e.state);
    case 'blocked': return e.state === 'blocked';
    case 'scheduled': return e.type === 'email' && e.schedule?.status === 'scheduled';
    case 'approved': return e.type === 'email' && e.state === 'approved';
    case 'sent': return e.type === 'email' && e.state === 'sent';
    case 'hidden': return HIDDEN.includes(e.state);
  }
  return true;
}

@Component({
  selector: 'jp-applications',
  imports: [TPipe, RouterLink],
  template: `
  <div class="page-head">
    @if (emailsMode) { <div><h1>{{ 'nav.emails' | t }}</h1><p class="muted">{{ 'x.em.pageSubtitle' | t }}</p></div> }
    @else {
    <div><h1>{{ 'apps.title' | t }}</h1><p class="muted">{{ 'apps.subtitle' | t: { n: all().length } }}</p></div>
    <div class="seg big" role="tablist">
      @for (v of views; track v) { <button role="tab" [class.on]="view() === v" (click)="setView(v)">{{ 'x.views.' + v | t }}</button> }
    </div>
    }
  </div>
  @if (error()) { <div class="notice error">{{ 'common.error' | t }}: {{ error() }}</div> }

  @if (view() !== 'emails') {
  <div class="quick-filters">
    <div class="seg" role="tablist">
      @for (g of quickGroups; track g) { <button role="tab" [class.on]="quick() === g" [attr.aria-selected]="quick() === g" (click)="quick.set(g)">{{ 'x.app.quick.' + g | t: { n: quickCount(g) } }}</button> }
    </div>
    @if (quick() === 'todo') { <p class="hint">{{ 'x.app.quickHint' | t }}</p> }
  </div>
  <div class="filters card">
    <input class="grow" type="search" [placeholder]="'apps.searchPh' | t" [value]="q()" (input)="q.set($any($event.target).value)" [attr.aria-label]="'common.search' | t" />
    @if (view() === 'table') {
    <label>{{ 'apps.filters.column' | t }}
      <select (change)="column.set($any($event.target).value)" [value]="column()">
        <option value="">{{ 'common.all' | t }}</option>
        @for (c of columns; track c) { <option [value]="c">{{ 'board.' + c | t }}</option> }
      </select></label>
    <label>{{ 'apps.filters.status' | t }}
      <select (change)="status.set($any($event.target).value)" [value]="status()">
        <option value="">{{ 'common.all' | t }}</option>
        @for (s of statuses(); track s) { <option [value]="s">{{ s }}</option> }
      </select></label>
    }
    <label>{{ 'apps.filters.source' | t }}
      <select (change)="source.set($any($event.target).value)" [value]="source()">
        <option value="">{{ 'common.all' | t }}</option>
        @for (s of sources(); track s) { <option [value]="s">{{ s }}</option> }
      </select></label>
    <label>{{ 'apps.filters.mode' | t }}
      <select (change)="mode.set($any($event.target).value)" [value]="mode()">
        <option value="">{{ 'common.all' | t }}</option>
        @for (s of modes(); track s) { <option [value]="s">{{ s }}</option> }
      </select></label>
    <label>{{ 'apps.filters.minScore' | t }}<input type="number" min="0" max="100" class="narrow" [value]="minScore()" (input)="minScore.set($any($event.target).value)" /></label>
    <label>{{ 'common.from' | t }}<input type="date" [value]="from()" (input)="from.set($any($event.target).value)" /></label>
    <label>{{ 'common.to' | t }}<input type="date" [value]="to()" (input)="to.set($any($event.target).value)" /></label>
    <button type="button" class="btn ghost" (click)="clear()">{{ 'common.clear' | t }}</button>
  </div>
  }

  @switch (view()) {
  @case ('table') {
  <div class="card table-card">
    <div class="table-meta muted">{{ 'common.results' | t: { n: rows().length } }}</div>
    <div class="table-scroll">
    <table>
      <thead><tr>
        @for (h of headers; track h.key) {
          <th (click)="sortBy(h.key)" [attr.aria-sort]="sort() === h.key ? (asc() ? 'ascending' : 'descending') : 'none'" tabindex="0" (keydown.enter)="sortBy(h.key)">
            {{ h.label | t }}@if (sort() === h.key) { <span class="sort">{{ asc() ? '▲' : '▼' }}</span> }</th>
        }
        <th>{{ 'apps.cols.column' | t }}</th><th>{{ 'apps.cols.next' | t }}</th>
      </tr></thead>
      <tbody>
        @for (a of rows(); track a.id) {
          <tr class="clickable" (click)="open(a.id)">
            <td class="mono"><a [routerLink]="['/applications', a.id]" (click)="$event.stopPropagation()">{{ a.id }}</a></td>
            <td>{{ a.company }}</td>
            <td>{{ a.title }}<div class="muted small">{{ a.location || '' }}{{ a.work_mode ? ' · ' + a.work_mode : '' }}</div></td>
            <td><span class="status">{{ a.status }}</span></td>
            <td>{{ a.applied_date ? i18n.date(a.applied_date) : ('common.dateUnknown' | t) }}@if (a.date_confidence === 'ambiguous') { <span class="muted"> ?</span> }</td>
            <td>{{ a.source || '—' }}</td>
            <td>{{ a.fit_score ?? '—' }}</td>
            <td><span class="pill col-{{ a.column }}">{{ 'board.' + a.column | t }}</span>@if (a.badge) { <span class="pill subtle">{{ 'badge.' + a.badge | t }}</span> }</td>
            <td class="small">{{ a.next_action || '' }}@if (a.next_action_date) { <div class="muted">{{ i18n.date(a.next_action_date) }}</div> }</td>
          </tr>
        } @empty { <tr><td colspan="9" class="empty">{{ 'apps.empty' | t }}</td></tr> }
      </tbody>
    </table>
    </div>
  </div>
  }
  @case ('board') {
    <p class="hint">{{ 'x.app.moveHint' | t }}</p>
    <div class="board">
      @for (c of columns; track c) {
        <section class="board-col" [class.drop-ok]="dragging() && canDrop(c)" (dragover)="canDrop(c) && $event.preventDefault()" (drop)="drop(c)">
          <h3>{{ 'board.' + c | t }} <span class="muted">{{ cardsIn(c).length }}</span></h3>
          @for (k of cardsIn(c); track k.id) {
            <div class="kcard" [attr.draggable]="k.app && isSubmitted(k.status)" (dragstart)="dragging.set(k)" (dragend)="dragging.set(null)">
              @if (k.app) { <a [routerLink]="['/applications', k.id]" class="mono small">{{ k.id }}</a> } @else { <a routerLink="/discovery" [queryParams]="{ id: k.id }" class="mono small">{{ k.id }}</a> }
              <div class="kcard-title">{{ k.title }}</div><div class="small muted">{{ k.company }}</div>
              <div>@if (k.badge) { <span class="pill subtle">{{ 'badge.' + k.badge | t }}</span> }@if (k.fit_score != null) { <span class="score">{{ k.fit_score }}</span> }</div>
            </div>
          }
        </section>
      }
    </div>
    @if (pending(); as p) {
      <div class="modal-backdrop" role="dialog" aria-modal="true">
        <form class="modal" (submit)="$event.preventDefault(); confirmMove()">
          <h2>{{ p.card.id }} → {{ 'board.' + p.column | t }}</h2>
          <label class="block">{{ 'x.app.status' | t }}<select [value]="p.status" (change)="setPending('status', $any($event.target).value)">@for (s of drops[p.column]; track s) { <option [value]="s">{{ s }}</option> }</select></label>
          @if (p.status === 'Rejected') { <label class="block">{{ 'x.app.rejectReason' | t }}<input required [value]="p.reason" (input)="setPending('reason', $any($event.target).value)" /></label> }
          @if (moveError()) { <p class="error">{{ moveError() }}</p> }
          <div class="modal-actions"><button type="button" class="btn ghost" (click)="pending.set(null)">{{ 'common.cancel' | t }}</button><button class="btn primary" type="submit" [disabled]="p.status === 'Rejected' && !p.reason.trim()">{{ 'common.confirm' | t }}</button></div>
        </form>
      </div>
    }
  }
  @case ('emails') {
    <div class="filters card">
      <div class="seg" role="tablist">
        @for (f of mailFilters; track f) { <button role="tab" [class.on]="mailFilter() === f" (click)="setMailFilter(f)">{{ 'x.em.filters.' + f | t }} <span class="muted small">{{ mailCount(f) }}</span></button> }
      </div>
      <div class="seg" role="tablist" [attr.aria-label]="'x.em.ch.label' | t">
        @for (c of channels; track c) { <button role="tab" [class.on]="channel() === c" (click)="setChannel(c)">{{ 'x.em.ch.' + c | t }}</button> }
      </div>
      <input class="grow" type="search" [placeholder]="'apps.searchPh' | t" [value]="q()" (input)="q.set($any($event.target).value)" [attr.aria-label]="'common.search' | t" />
    </div>
    @if (mailFilter() === 'all') { <p class="hint">{{ 'x.em.hiddenNote' | t }}</p> }
    <div class="card table-card"><div class="table-scroll"><table>
      <thead><tr><th>ID</th><th>{{ 'x.em.company' | t }}</th><th>{{ 'x.mail.subject' | t }}</th><th>{{ 'x.em.recipient' | t }}</th><th>{{ 'x.app.status' | t }}</th><th>{{ 'apps.cols.id' | t }}</th></tr></thead>
      <tbody>@for (e of mailRows(); track e.id) {
        <tr class="clickable" (click)="openMail(e)">
          <td class="mono"><a [routerLink]="[e.type === 'research' ? '/research' : '/emails', e.id]" (click)="$event.stopPropagation()">{{ e.id }}</a><br /><span class="muted small">{{ 'x.em.type.' + (e.channel === 'linkedin' ? 'linkedin' : e.type) | t }}</span></td>
          <td>{{ e.company || '—' }}</td>
          <td>@if (e.type === 'email') { {{ e.subject }} <span class="muted small">{{ e.kind }}</span> } @else { <span class="muted small">{{ e.reason || e.alternatives || ('x.em.research.noDraft' | t) }}</span> }</td>
          <td>@if (e.recipient && e.channel === 'linkedin') { <span class="pill ok">in</span> <span class="small">{{ e.recipient.name || e.recipient.linkedin }}</span><br /><span class="muted small">{{ 'x.em.li.profile' | t }}</span> }
              @else if (e.recipient) { <span class="pill ok">✓</span> <span class="mono small">{{ e.recipient.email }}</span><br /><span class="muted small">{{ 'x.em.verified' | t }}</span> }
              @else if (e.type === 'email') { <span class="pill warn">!</span> <span class="small">{{ 'x.em.noVerified' | t }}</span>@if (e.recipient_problem) { <br /><span class="muted small">{{ e.recipient_problem }}</span> } }
              @else { <span class="muted small">{{ e.contact_ids || ('x.em.research.none' | t) }}</span> }</td>
          <td><span class="pill" [class.ok]="['ready', 'sent', 'contact_found', 'approved'].includes(e.state)" [class.warn]="['missing_recipient', 'research_required', 'research_in_progress', 'blocked', 'incomplete'].includes(e.state)">{{ 'x.em.state.' + e.state | t }}</span>@if (e.schedule?.status === 'scheduled') { <span class="pill ok" title="⏰">⏰ {{ 'x.em.sch.pill' | t: { when: when(e.schedule.send_at) } }}</span> }@if (e.version) { <span class="muted small"> v{{ e.version }}</span> }</td>
          <td class="mono small">{{ e.app_id }}</td></tr>
      } @empty { <tr><td colspan="6" class="empty">{{ 'x.mail.none' | t }}</td></tr> }</tbody>
    </table></div></div>
  }
  }`,
})
export class ApplicationsPage implements OnInit {
  protected i18n = inject(I18n);
  private api = inject(Api);
  protected router = inject(Router);
  protected columns = COLUMNS;
  protected drops = DROP;
  // E-mails have their own page in the menu (Mohamed, 2026-12-09): /emails reuses this component in e-mail mode.
  private route = inject(ActivatedRoute);
  protected emailsMode = this.route.snapshot.data['mode'] === 'emails';
  protected views: View[] = ['table', 'board'];
  protected headers: { key: SortKey; label: string }[] = [
    { key: 'id', label: 'apps.cols.id' }, { key: 'company', label: 'apps.cols.company' }, { key: 'title', label: 'apps.cols.title' },
    { key: 'status', label: 'apps.cols.status' }, { key: 'applied_date', label: 'apps.cols.applied' }, { key: 'source', label: 'apps.cols.source' }, { key: 'fit_score', label: 'apps.cols.score' },
  ];
  protected view = signal<View>(this.initialView());
  protected all = signal<App[]>([]);
  protected vacancies = signal<any[]>([]);
  protected emails = signal<any[]>([]);
  protected research = signal<any[]>([]);
  protected mailFilters = MAIL_FILTERS;
  when(ms: number) { return new Date(ms).toLocaleString(undefined, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); }
  protected mailFilter = signal<string>(MAIL_FILTERS.includes(new URLSearchParams(location.search).get('filter') ?? '') ? new URLSearchParams(location.search).get('filter')! : 'all');
  // channel (Mohamed, 2026-12-12): LinkedIn messages live in the same list, with the same status filters
  protected channels = ['all', 'email', 'linkedin'];
  protected channel = signal<string>(['email', 'linkedin'].includes(new URLSearchParams(location.search).get('channel') ?? '') ? new URLSearchParams(location.search).get('channel')! : 'all');
  setChannel(c: string) { this.channel.set(c); }
  private mailAll = computed(() => [...this.emails(), ...this.research()].filter((e) => this.channel() === 'all' || (this.channel() === 'linkedin' ? e.channel === 'linkedin' : e.channel !== 'linkedin')));
  mailCount(f: string) { return this.mailAll().filter((e) => inMailFilter(e, f)).length; }
  protected mailRows = computed(() => { const q = this.q().trim().toLowerCase(); return this.mailAll().filter((e) => inMailFilter(e, this.mailFilter()) && (!q || [e.id, e.company, e.subject, e.app_id, e.to].some((x: string) => x?.toLowerCase().includes(q)))); });
  setMailFilter(f: string) { this.mailFilter.set(f); }
  openMail(e: any) { this.router.navigate([e.type === 'research' ? '/research' : '/emails', e.id]); }
  protected error = signal('');
  protected q = signal(''); protected column = signal(''); protected status = signal(''); protected source = signal(''); protected mode = signal('');
  protected minScore = signal(''); protected from = signal(''); protected to = signal('');
  protected sort = signal<SortKey>('applied_date'); protected asc = signal(false);
  protected quickGroups: Quick[] = ['all', 'todo', 'active', 'closed'];
  protected quick = signal<Quick>((['all', 'todo', 'active', 'closed'] as string[]).includes(new URLSearchParams(location.search).get('group') ?? '') ? new URLSearchParams(location.search).get('group') as Quick : 'all');
  quickCount(g: Quick) { return this.filtered().filter((a) => inQuick(a.status, g)).length; }
  protected dragging = signal<Card | null>(null);
  protected pending = signal<{ card: Card; column: string; status: string; reason: string } | null>(null);
  protected moveError = signal('');
  protected statuses = computed(() => [...new Set(this.all().map((a) => a.status))].sort());
  protected sources = computed(() => [...new Set(this.all().map((a) => a.source).filter(Boolean) as string[])].sort());
  protected modes = computed(() => [...new Set(this.all().map((a) => a.work_mode).filter(Boolean) as string[])].sort());
  private filtered = computed(() => {
    const q = this.q().trim().toLowerCase(); const min = Number(this.minScore() || 0);
    return this.all().filter((a) =>
      (!q || [a.id, a.company, a.title, a.notes, a.location].some((x) => x?.toLowerCase().includes(q))) &&
      (!this.source() || a.source === this.source()) && (!this.mode() || a.work_mode === this.mode()) &&
      (!min || (a.fit_score ?? -1) >= min) &&
      (!this.from() || (a.applied_date ?? '') >= this.from()) && (!this.to() || (!!a.applied_date && a.applied_date <= this.to())));
  });
  protected rows = computed(() => {
    const list = this.filtered().filter((a) => inQuick(a.status, this.quick()) && (!this.column() || a.column === this.column()) && (!this.status() || a.status === this.status()));
    const k = this.sort(); const dir = this.asc() ? 1 : -1;
    return [...list].sort((x, y) => {
      const tx = TODO.includes(x.status) ? 0 : 1, ty = TODO.includes(y.status) ? 0 : 1;
      if (tx !== ty) return tx - ty;   // waiting for Mohamed: always on top
      const a = x[k] ?? '', b = y[k] ?? '';
      if (a === b) return 0;
      if (a === '') return 1; if (b === '') return -1;   // unknown values always last
      return (a < b ? -1 : 1) * dir;
    });
  });
  private cards = computed<Card[]>(() => {
    const q = this.q().trim().toLowerCase(); const min = Number(this.minScore() || 0);
    const vac = this.vacancies().filter((v) => !v.application && ['new', 'under_review'].includes(v.board?.column))
      .filter((v) => (!q || [v.id, v.company, v.title].some((x: string) => x?.toLowerCase().includes(q))) && (!this.source() || v.source === this.source()) && (!min || (v.fit_score ?? -1) >= min))
      .map((v) => ({ id: v.id, company: v.company, title: v.title, column: v.board.column, badge: v.board.badge, status: v.status, fit_score: v.fit_score, app: false }));
    return [...vac, ...this.filtered().filter((a) => inQuick(a.status, this.quick())).map((a) => ({ id: a.id, company: a.company, title: a.title, column: a.column, badge: a.badge, status: a.status, fit_score: a.fit_score, app: true }))];
  });
  private initialView(): View {
    if (this.route.snapshot.data['mode'] === 'emails') return 'emails';
    const v = new URLSearchParams(location.search).get('view') ?? (() => { try { return localStorage.getItem(VIEW_KEY); } catch { return null; } })();
    return v === 'board' ? 'board' : 'table';
  }
  setView(v: View) { this.view.set(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* ignore */ } }
  cardsIn(c: string) { return this.cards().filter((k) => k.column === c); }
  isSubmitted(s: string) { return SUBMITTED.includes(s); }
  canDrop(c: string) { const d = this.dragging(); return !!d && !!DROP[c] && DROP[c].some((s) => s !== d.status); }
  drop(c: string) { const d = this.dragging(); this.dragging.set(null); if (!d || !DROP[c]) return; this.moveError.set(''); this.pending.set({ card: d, column: c, status: DROP[c].find((s) => s !== d.status)!, reason: '' }); }
  setPending(k: 'status' | 'reason', v: string) { this.pending.update((p) => (p ? { ...p, [k]: v } : p)); }
  async confirmMove() {
    const p = this.pending(); if (!p) return;
    try { await this.api.post(`/api/applications/${p.card.id}/status`, { status: p.status, reason: p.reason }); this.pending.set(null); await this.ngOnInit(); }
    catch (e: any) { this.moveError.set(e?.message ?? 'error'); }
  }
  open(id: string) { this.router.navigate(['/applications', id]); }
  async ngOnInit() {
    // old links (/applications?view=emails&filter=x) now open the E-mails page
    if (!this.emailsMode && new URLSearchParams(location.search).get('view') === 'emails') { const f = new URLSearchParams(location.search).get('filter'); this.router.navigate(['/emails'], { queryParams: f ? { filter: f } : {}, replaceUrl: true }); return; }
    try {
      const [a, d, e] = await Promise.all([this.api.get<{ applications: App[] }>('/api/applications'), this.api.get<any>('/api/discovery'), this.api.get<any>('/api/emails')]);
      this.all.set(a.applications.filter((x: any) => !x.email_pending)); this.vacancies.set(d.vacancies); this.emails.set(e.emails); this.research.set(e.research ?? []);
    } catch (e: any) { if (e?.status !== 401) this.error.set(e?.message ?? ''); }
  }
  sortBy(k: SortKey) { if (this.sort() === k) this.asc.update((v) => !v); else { this.sort.set(k); this.asc.set(k !== 'applied_date' && k !== 'fit_score'); } }
  clear() { this.quick.set('all'); for (const s of [this.q, this.column, this.status, this.source, this.mode, this.minScore, this.from, this.to]) s.set(''); }
}
