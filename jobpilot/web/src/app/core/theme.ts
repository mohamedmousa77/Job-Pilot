import { Injectable, effect, signal } from '@angular/core';

export type ThemeChoice = 'light' | 'dark' | 'system';
const KEY = 'jobpilot.theme';

@Injectable({ providedIn: 'root' })
export class Theme {
  readonly choice = signal<ThemeChoice>(this.initial());
  private media = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
  readonly systemDark = signal(!!this.media?.matches);

  constructor() {
    this.media?.addEventListener?.('change', (e) => this.systemDark.set(e.matches));
    effect(() => {
      const c = this.choice();
      const resolved = c === 'system' ? (this.systemDark() ? 'dark' : 'light') : c;
      document.documentElement.setAttribute('data-theme', resolved);
      try { localStorage.setItem(KEY, c); } catch { /* private mode */ }
    });
  }
  resolved(): 'light' | 'dark' { const c = this.choice(); return c === 'system' ? (this.systemDark() ? 'dark' : 'light') : c; }
  toggle() { this.choice.set(this.resolved() === 'dark' ? 'light' : 'dark'); }

  private initial(): ThemeChoice {
    const q = new URLSearchParams(location.search).get('theme');
    if (q === 'light' || q === 'dark' || q === 'system') return q;
    try { const v = localStorage.getItem(KEY); if (v === 'light' || v === 'dark' || v === 'system') return v; } catch { /* ignore */ }
    return 'system';
  }
}
