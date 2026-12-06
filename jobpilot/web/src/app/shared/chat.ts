import { Component, OnDestroy, effect, inject, input, signal } from '@angular/core';
import { I18n, TPipe } from '../i18n/i18n';
import { Api } from '../core/api';

interface Msg { id: number; role: string; text: string; at: number; status: string; usage: any; }
interface Chat { id: number; agent: string; app_id: string | null; title: string; running: boolean; messages: Msg[]; updated: number; n?: number; }

/** Conversation with the Orchestrator or one agent (claude -p, unattended restrictions: no approvals). */
@Component({
  selector: 'jp-chat',
  imports: [TPipe],
  template: `
  <div class="chat">
    <div class="chat-head">
      <select [value]="chatId() ?? ''" (change)="open(+$any($event.target).value)" [attr.aria-label]="'x.agents.chats' | t">
        @for (c of chats(); track c.id) { <option [value]="c.id">#{{ c.id }} {{ c.title }} ({{ c.n ?? 0 }})</option> }
      </select>
      <button type="button" class="btn small" (click)="create()">{{ 'x.agents.newChat' | t }}</button>
    </div>
    <p class="hint">{{ 'x.agents.chatRules' | t }}</p>
    <div class="chat-log" #log>
      @for (m of chat()?.messages ?? []; track m.id) {
        <div class="msg" [class.me]="m.role === 'user'" [class.err]="m.status === 'error'">
          @if (m.status === 'running') { <span class="muted">{{ 'x.agents.thinking' | t }}</span> } @else { <div class="msg-text">{{ m.text }}</div> }
          <div class="msg-meta">{{ i18n.time(isoOf(m.at)) }}@if (m.usage?.output_tokens) { · {{ 'x.agents.cost' | t: { t: m.usage.output_tokens, s: ((m.usage.duration_ms || 0) / 1000).toFixed(0) } }} }</div>
        </div>
      }
    </div>
    <form class="chat-input" (submit)="$event.preventDefault(); send()">
      <textarea rows="2" [placeholder]="'x.agents.placeholder' | t" [value]="text()" (input)="text.set($any($event.target).value)" (keydown.control.enter)="send()"></textarea>
      @if (chat()?.running) { <button type="button" class="btn" (click)="cancel()">{{ 'x.agents.cancel' | t }}</button> }
      <button type="submit" class="btn primary" [disabled]="!text().trim() || chat()?.running">{{ 'x.agents.send' | t }}</button>
    </form>
    @if (error()) { <p class="error small">{{ error() }}</p> }
  </div>`,
})
export class ChatBox implements OnDestroy {
  readonly agent = input.required<string>();
  readonly appId = input<string | null>(null);
  protected i18n = inject(I18n);
  private api = inject(Api);
  protected chats = signal<Chat[]>([]);
  protected chat = signal<Chat | null>(null);
  protected chatId = signal<number | null>(null);
  protected text = signal('');
  protected error = signal('');
  private timer: any;
  constructor() { effect(() => { this.agent(); this.appId(); this.reload(); }); }
  ngOnDestroy() { clearTimeout(this.timer); }
  isoOf(ms: number) { return new Date(ms).toISOString(); }
  async reload() {
    const q = new URLSearchParams({ agent: this.agent(), ...(this.appId() ? { app_id: this.appId()! } : {}) });
    const r = await this.api.get<{ chats: Chat[] }>(`/api/chats?${q}`);
    this.chats.set(r.chats);
    if (r.chats.length) await this.open(r.chats[0].id); else { this.chat.set(null); this.chatId.set(null); }
  }
  async open(id: number) { this.chatId.set(id); await this.poll(); }
  async create() { const c = await this.api.post<Chat>('/api/chats', { agent: this.agent(), app_id: this.appId() }); await this.reload(); await this.open(c.id); }
  async send() {
    const t = this.text().trim(); if (!t) return;
    this.error.set('');
    try {
      if (!this.chatId()) { const c = await this.api.post<Chat>('/api/chats', { agent: this.agent(), app_id: this.appId() }); this.chatId.set(c.id); }
      await this.api.post(`/api/chats/${this.chatId()}/messages`, { text: t });
      this.text.set(''); await this.poll();
    } catch (e: any) { this.error.set(e?.message ?? 'error'); }
  }
  async cancel() { await this.api.post(`/api/chats/${this.chatId()}/cancel`); await this.poll(); }
  private async poll() {
    clearTimeout(this.timer);
    if (!this.chatId()) return;
    const c = await this.api.get<Chat>(`/api/chats/${this.chatId()}`);
    this.chat.set(c);
    if (c.running) this.timer = setTimeout(() => this.poll(), 2500);
    else { const r = await this.api.get<{ chats: Chat[] }>(`/api/chats?${new URLSearchParams({ agent: this.agent(), ...(this.appId() ? { app_id: this.appId()! } : {}) })}`); this.chats.set(r.chats); }
  }
}
