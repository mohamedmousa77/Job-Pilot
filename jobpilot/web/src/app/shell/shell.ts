import { Component, computed, effect, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet, NavigationEnd } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { filter, map } from 'rxjs';
import { I18n, TPipe } from '../i18n/i18n';
import { Theme } from '../core/theme';
import { Auth } from '../core/auth';
import { Api } from '../core/api';

const NAV = [
  { path: '/command', key: 'nav.command', icon: 'M3 12l9-8 9 8M5 10v10h14V10' },
  { path: '/applications', key: 'nav.applications', icon: 'M4 6h16M4 12h16M4 18h10' },
  { path: '/emails', key: 'nav.emails', icon: 'M3 6h18v12H3zM3 6l9 7l9-7' },
  { path: '/discovery', key: 'nav.discovery', icon: 'M11 4a7 7 0 1 1 0 14a7 7 0 0 1 0-14zM20 20l-4-4' },
  { path: '/agents', key: 'nav.agents', icon: 'M12 3a4 4 0 1 1 0 8a4 4 0 0 1 0-8zM4 21a8 8 0 0 1 16 0' },
  { path: '/statistics', key: 'nav.statistics', icon: 'M5 20V10M12 20V4M19 20v-7' },
  { path: '/settings', key: 'nav.settings', icon: 'M12 9a3 3 0 1 1 0 6a3 3 0 0 1 0-6zM4 12h2M18 12h2M12 4v2M12 18v2' },
];

@Component({
  selector: 'jp-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, TPipe],
  template: `
  <div class="layout">
    <aside class="sidebar">
      <div class="brand"><span class="logo" aria-hidden="true">◆</span><span>JobPilot</span></div>
      <nav aria-label="Main">
        @for (n of nav; track n.path) {
          <a [routerLink]="n.path" routerLinkActive="active" class="nav-item">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path [attr.d]="n.icon"/></svg>{{ n.key | t }}
          </a>
        }
      </nav>
      <div class="sidebar-foot">{{ 'login.localOnly' | t }}</div>
    </aside>
    <div class="main">
      <header class="topbar">
        <div class="crumb">{{ title() | t }}</div>
        <div class="top-actions">
          <div class="notif-wrap">
            <button type="button" class="icon-btn" (click)="toggleNotif()" [attr.aria-label]="'x.notif.title' | t" [title]="'x.notif.title' | t">🔔@if (unread() > 0) { <span class="badge-count">{{ unread() }}</span> }</button>
            @if (notifOpen()) {
              <div class="notif-panel" role="dialog" [attr.aria-label]="'x.notif.title' | t">
                <div class="row"><b>{{ 'x.notif.title' | t }}</b><button class="btn small ghost" (click)="markAll()">{{ 'x.notif.markAll' | t }}</button></div>
                <ul class="list small">@for (n of notifs(); track n.id) {
                  <li [class.unread]="!n.read"><a [href]="n.link || '#'" (click)="openNotif($event, n)"><b>{{ n.title }}</b></a><div class="muted">{{ n.text }}</div><div class="hint">{{ i18n.date(iso(n.at)) }} {{ i18n.time(iso(n.at)) }}</div></li>
                } @empty { <li class="empty">{{ 'x.notif.none' | t }}</li> }</ul>
              </div>
            }
          </div>
          <div class="seg" role="group" [attr.aria-label]="'common.language' | t">
            <button type="button" [class.on]="i18n.lang() === 'en'" (click)="i18n.lang.set('en')">EN</button>
            <button type="button" [class.on]="i18n.lang() === 'it'" (click)="i18n.lang.set('it')">IT</button>
          </div>
          <button type="button" class="icon-btn" (click)="theme.toggle()" [attr.aria-label]="'common.toggleTheme' | t" [title]="'common.toggleTheme' | t">
            {{ theme.resolved() === 'dark' ? '☀' : '☾' }}
          </button>
          <button type="button" class="btn ghost" (click)="signOut()">{{ 'nav.signOut' | t }}</button>
        </div>
      </header>
      <main class="content"><router-outlet /></main>
    </div>
  </div>

  @if (auth.confirmRequest(); as req) {
    <div class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
      <form class="modal" (submit)="$event.preventDefault(); confirmPw(req)">
        <h2 id="confirm-title">{{ 'confirm.title' | t }}</h2>
        <p class="muted">{{ 'confirm.text' | t }}</p>
        <input type="password" autocomplete="current-password" [value]="pw()" (input)="pw.set($any($event.target).value)" autofocus />
        @if (pwError()) { <p class="error">{{ 'confirm.wrong' | t }}</p> }
        <div class="modal-actions">
          <button type="button" class="btn ghost" (click)="req.resolve(false); pw.set('')">{{ 'common.cancel' | t }}</button>
          <button type="submit" class="btn primary">{{ 'common.confirm' | t }}</button>
        </div>
      </form>
    </div>
  }`,
})
export class Shell {
  protected i18n = inject(I18n);
  protected theme = inject(Theme);
  protected auth = inject(Auth);
  private api = inject(Api);
  private router = inject(Router);
  protected nav = NAV;
  protected pw = signal('');
  protected pwError = signal(false);
  private url = toSignal(this.router.events.pipe(filter((e) => e instanceof NavigationEnd), map(() => this.router.url)), { initialValue: this.router.url });
  protected title = computed(() => NAV.find((n) => this.url().startsWith(n.path))?.key ?? 'app.name');

  protected unread = signal(0);
  protected notifs = signal<any[]>([]);
  protected notifOpen = signal(false);
  iso(ms: number) { return ms ? new Date(ms).toISOString() : ''; }
  private async pollNotif() {
    try { const r = await this.api.get<any>('/api/notifications'); this.unread.set(r.unread); this.notifs.set(r.items.slice(0, 40)); } catch { /* signed out: the shell redirects */ }
  }
  toggleNotif() { this.notifOpen.update((v) => !v); if (this.notifOpen()) this.pollNotif(); }
  async markAll() { await this.api.post('/api/notifications/all/read'); await this.pollNotif(); }
  async openNotif(ev: Event, n: any) {
    ev.preventDefault(); this.notifOpen.set(false);
    if (!n.read) { await this.api.post(`/api/notifications/${n.id}/read`).catch(() => {}); this.pollNotif(); }
    if (n.link) this.router.navigateByUrl(n.link);
  }
  constructor() {
    this.pollNotif(); setInterval(() => this.pollNotif(), 60000);
    // the server ended the session (inactivity, logout elsewhere): back to the sign-in page, keeping the page to return to
    effect(() => { if (this.api.signedOut() > 0) this.router.navigate(['/login'], { queryParams: { next: this.router.url } }); });
  }
  async signOut() { await this.auth.logout(); this.router.navigate(['/login']); }
  async confirmPw(req: { resolve: (ok: boolean) => void }) {
    this.pwError.set(false);
    try { await this.auth.confirm(this.pw()); this.pw.set(''); req.resolve(true); }
    catch { this.pwError.set(true); }
  }
}
