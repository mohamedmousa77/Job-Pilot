import { Injectable, signal } from '@angular/core';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public extra: Record<string, unknown> = {}) { super(message); }
}

/** Thin fetch wrapper: same-origin cookies, JSON only, CSRF header on every state-changing call. */
@Injectable({ providedIn: 'root' })
export class Api {
  private csrf = '';
  /** Incremented whenever the server says the session is gone (401). */
  readonly signedOut = signal(0);

  setCsrf(token: string | undefined) { this.csrf = token ?? ''; }

  get<T>(url: string): Promise<T> { return this.call<T>('GET', url); }
  post<T>(url: string, body: unknown = {}): Promise<T> { return this.call<T>('POST', url, body); }

  private async call<T>(method: string, url: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (method !== 'GET') { headers['Content-Type'] = 'application/json'; if (this.csrf) headers['X-CSRF-Token'] = this.csrf; }
    const res = await fetch(url, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) });
    let data: any = null;
    try { data = await res.json(); } catch { /* empty body */ }
    if (!res.ok) {
      if (res.status === 401 && !url.startsWith('/api/auth/')) this.signedOut.update((n) => n + 1);
      throw new ApiError(res.status, data?.error ?? 'error', data?.message ?? res.statusText, data ?? {});
    }
    return data as T;
  }
}
