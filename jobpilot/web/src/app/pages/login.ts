import { Component, OnInit, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { I18n, TPipe } from '../i18n/i18n';
import { Theme } from '../core/theme';
import { Auth } from '../core/auth';
import { ApiError } from '../core/api';

@Component({
  selector: 'jp-login',
  imports: [TPipe],
  template: `
  <div class="login-wrap">
    <div class="login-top">
      <div class="seg" role="group" [attr.aria-label]="'common.language' | t">
        <button type="button" [class.on]="i18n.lang() === 'en'" (click)="i18n.lang.set('en')">EN</button>
        <button type="button" [class.on]="i18n.lang() === 'it'" (click)="i18n.lang.set('it')">IT</button>
      </div>
      <button type="button" class="icon-btn" (click)="theme.toggle()" [attr.aria-label]="'common.toggleTheme' | t">{{ theme.resolved() === 'dark' ? '☀' : '☾' }}</button>
    </div>
    <div class="login-card">
      <div class="brand big"><span class="logo" aria-hidden="true">◆</span><span>JobPilot</span></div>
      <p class="muted">{{ 'app.tagline' | t }}</p>
      @if (configured() === false) {
        <div class="notice">
          <strong>{{ 'login.notConfigured' | t }}</strong>
          <p>{{ 'login.notConfiguredHint' | t }}</p>
          <code>node jobpilot\\server\\cli.mjs set-password</code>
        </div>
      } @else {
        <form (submit)="$event.preventDefault(); submit()">
          <h1>{{ 'login.title' | t }}</h1>
          <label for="pw">{{ 'login.password' | t }}</label>
          <input id="pw" type="password" autocomplete="current-password" [value]="password()" (input)="password.set($any($event.target).value)" autofocus />
          <label class="check"><input type="checkbox" [checked]="trust()" (change)="trust.set($any($event.target).checked)" /> {{ 'login.trust' | t }}</label>
          <p class="hint">{{ 'login.trustHint' | t }}</p>
          @if (error()) { <p class="error" role="alert">{{ error() }}</p> }
          <button type="submit" class="btn primary wide" [disabled]="busy() || !password()">{{ 'login.submit' | t }}</button>
        </form>
      }
      <p class="hint center">{{ 'login.localOnly' | t }}</p>
    </div>
  </div>`,
})
export class LoginPage implements OnInit {
  protected i18n = inject(I18n);
  protected theme = inject(Theme);
  private auth = inject(Auth);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  protected password = signal('');
  protected trust = signal(false);
  protected busy = signal(false);
  protected error = signal('');
  protected configured = signal<boolean | null>(null);

  async ngOnInit() {
    try { const s = await this.auth.refresh(); this.configured.set(s.configured); if (s.authenticated) this.go(); }
    catch { this.error.set(this.i18n.t('common.error')); }
  }
  async submit() {
    this.busy.set(true); this.error.set('');
    try { await this.auth.login(this.password(), this.trust()); this.password.set(''); this.go(); }
    catch (e) {
      if (e instanceof ApiError && e.code === 'rate_limited') this.error.set(this.i18n.t('login.limited', { n: Math.ceil(Number(e.extra['retry_after_sec'] ?? 900) / 60) }));
      else if (e instanceof ApiError && e.code === 'not_configured') this.configured.set(false);
      else this.error.set(this.i18n.t('login.wrong'));
    } finally { this.busy.set(false); }
  }
  private go() {
    const next = this.route.snapshot.queryParamMap.get('next');
    this.router.navigateByUrl(next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/login') ? next : '/command');
  }
}
