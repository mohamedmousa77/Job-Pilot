import { Injectable, Pipe, PipeTransform, effect, inject, signal } from '@angular/core';
import { en, Dict } from './en';
import { it } from './it';

export type Lang = 'en' | 'it';
const DICTS: Record<Lang, Dict> = { en, it };
const KEY = 'jobpilot.lang';

/** Runtime language switching: no reload, so the current page and anything typed stay as they are. */
@Injectable({ providedIn: 'root' })
export class I18n {
  readonly lang = signal<Lang>(this.initial());
  constructor() {
    effect(() => { const l = this.lang(); document.documentElement.lang = l; try { localStorage.setItem(KEY, l); } catch { /* ignore */ } });
  }
  t(key: string, params?: Record<string, string | number>): string {
    let v: any = DICTS[this.lang()];
    for (const part of key.split('.')) v = v?.[part];
    let s = typeof v === 'string' || typeof v === 'number' ? String(v) : key;
    if (params) for (const [k, p] of Object.entries(params)) s = s.replaceAll(`{${k}}`, String(p));
    return s;
  }
  locale(): string { return this.lang() === 'it' ? 'it-IT' : 'en-GB'; }
  date(iso: string | null | undefined): string {
    if (!iso) return '';
    const d = new Date(iso.length === 10 ? iso + 'T12:00:00' : iso.replace(' ', 'T'));
    return isNaN(+d) ? iso : d.toLocaleDateString(this.locale(), { day: '2-digit', month: 'short', year: 'numeric' });
  }
  time(iso: string | null | undefined): string {
    if (!iso) return '';
    const d = new Date(String(iso).replace(' ', 'T'));
    return isNaN(+d) ? String(iso) : d.toLocaleTimeString(this.locale(), { hour: '2-digit', minute: '2-digit' });
  }
  private initial(): Lang {
    const q = new URLSearchParams(location.search).get('lang');
    if (q === 'en' || q === 'it') return q;
    try { const v = localStorage.getItem(KEY); if (v === 'en' || v === 'it') return v; } catch { /* ignore */ }
    return navigator.language?.toLowerCase().startsWith('it') ? 'it' : 'en';
  }
}

@Pipe({ name: 't', pure: false })
export class TPipe implements PipeTransform {
  private i18n = inject(I18n);
  transform(key: string, params?: Record<string, string | number>): string { return this.i18n.t(key, params); }
}
