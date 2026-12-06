import { Injectable, inject, signal } from '@angular/core';
import { Api, ApiError } from './api';

export interface AuthState { configured: boolean; authenticated: boolean; csrf?: string; trusted?: boolean; idle_minutes?: number; }

@Injectable({ providedIn: 'root' })
export class Auth {
  private api = inject(Api);
  readonly state = signal<AuthState | null>(null);
  /** Set when a sensitive action needs the password again; the shell shows the confirm dialog. */
  readonly confirmRequest = signal<{ resolve: (ok: boolean) => void } | null>(null);

  async refresh(): Promise<AuthState> {
    const s = await this.api.get<AuthState>('/api/auth/state');
    this.api.setCsrf(s.csrf);
    this.state.set(s);
    return s;
  }
  async login(password: string, trust: boolean) {
    const r = await this.api.post<{ csrf: string; trusted: boolean }>('/api/auth/login', { password, trust });
    this.api.setCsrf(r.csrf);
    await this.refresh();
  }
  async logout(everywhere = false) {
    try { await this.api.post('/api/auth/logout', { everywhere }); } finally { this.api.setCsrf(''); await this.refresh().catch(() => this.state.set({ configured: true, authenticated: false })); }
  }
  /** Runs a sensitive call; if the server asks for the password again, asks the user once and retries. */
  async sensitive<T>(fn: () => Promise<T>): Promise<T | null> {
    try { return await fn(); }
    catch (e) {
      if (!(e instanceof ApiError) || e.code !== 'confirm_password') throw e;
      const ok = await new Promise<boolean>((resolve) => this.confirmRequest.set({ resolve }));
      this.confirmRequest.set(null);
      return ok ? fn() : null;
    }
  }
  async confirm(password: string): Promise<void> { await this.api.post('/api/auth/confirm', { password }); }
}
