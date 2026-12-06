import { Component, effect, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink, RouterLinkActive } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import { I18n, TPipe } from '../i18n/i18n';
import { Theme, ThemeChoice } from '../core/theme';
import { Api } from '../core/api';
import { Auth } from '../core/auth';

const SECTIONS = ['general', 'language', 'appearance', 'schedule', 'platforms', 'outlook', 'accounts', 'notifications', 'security', 'backups', 'preferences', 'system'];
const NOTIF = ['new_vacancy', 'app_awaiting', 'email_awaiting', 'employer_reply', 'interview', 'agent_failure', 'backup_failure', 'low_disk', 'execution'];
interface Device { id: string; label: string; created: number; last_used: number | null; expires: number; revoked: number; current: boolean; }
interface Backup { file: string; size: number; reason: string; created: string; modified: string; }
interface Check { name: string; ok: boolean; detail?: string; info?: boolean; }

@Component({
  selector: 'jp-settings',
  imports: [TPipe, RouterLink, RouterLinkActive],
  template: `
  <div class="page-head"><div><h1>{{ 'settings.title' | t }}</h1></div></div>
  <div class="settings">
    <nav class="subnav" aria-label="Settings">
      @for (s of sections; track s) { <a [routerLink]="['/settings', s]" routerLinkActive="active">{{ 'settings.sections.' + s | t }}</a> }
    </nav>
    <section class="card settings-body">
      <h2>{{ 'settings.sections.' + section() | t }}</h2>
      @if (note()) { <div class="notice" [class.error]="noteErr()">{{ note() }}</div> }
      @switch (section()) {
        @case ('general') {
          <p>{{ 'settings.general.text' | t }}</p>
          @if (info(); as i) { <dl class="kv"><dt>{{ 'settings.general.tracker' | t }}</dt><dd class="mono">{{ i.tracker.path }}</dd><dt>{{ 'settings.system.bind' | t }}</dt><dd class="mono">{{ i.bind }}</dd></dl> }
          @if (cfg(); as c) {
            <form class="stack narrow-form" (submit)="$event.preventDefault(); saveCfg()">
              <label>{{ 'x.set.startPage' | t }}<select [value]="c.general.start_page" (change)="c.general.start_page = $any($event.target).value">@for (p of startPages; track p) { <option [value]="p">{{ 'nav.' + p | t }}</option> }</select></label>
              <label>{{ 'x.set.minFit' | t }}<input type="number" min="0" max="100" [value]="c.general.min_fit_notify" (input)="c.general.min_fit_notify = +$any($event.target).value" /></label>
              <button class="btn primary" type="submit">{{ 'common.save' | t }}</button>
            </form>
          }
        }
        @case ('language') {
          <p>{{ 'settings.language.text' | t }}</p>
          <div class="seg big">
            <button type="button" [class.on]="i18n.lang() === 'en'" (click)="i18n.lang.set('en')">English</button>
            <button type="button" [class.on]="i18n.lang() === 'it'" (click)="i18n.lang.set('it')">Italiano</button>
          </div>
        }
        @case ('appearance') {
          <p>{{ 'settings.appearance.text' | t }}</p>
          <div class="seg big">
            @for (c of themes; track c) { <button type="button" [class.on]="theme.choice() === c" (click)="theme.choice.set(c)">{{ 'common.' + c | t }}</button> }
          </div>
        }
        @case ('schedule') {
          <p>{{ 'x.set.scheduleNote' | t }}</p>
          <h3>{{ 'x.set.schedule' | t }}</h3>
          <table class="compact"><thead><tr><th>Task</th><th>{{ 'x.app.status' | t }}</th><th>{{ 'x.agents.last' | t }}</th><th>{{ 'x.agents.next' | t }}</th></tr></thead><tbody>
            @for (t of tasks(); track t.name) { <tr><td><b>{{ t.name }}</b><div class="small muted">{{ t.description }}</div></td><td>{{ t.state }}</td><td>{{ t.last_run || '—' }} · {{ t.last_result_text || '—' }}</td><td>{{ t.next_run || '—' }}</td></tr> }
          </tbody></table>
        }
        @case ('platforms') {
          <p>{{ 'x.set.platformsText' | t }}</p>
          <table class="compact"><tbody>@for (p of platforms(); track p.id) { <tr><td><b>{{ p.name }}</b></td><td><span class="pill" [class.ok]="p.automation === 'supported'" [class.subtle]="p.automation !== 'supported'">{{ 'x.set.automation.' + p.automation | t }}</span></td><td class="small muted">{{ p.reason || '' }}</td></tr> }</tbody></table>
        }
        @case ('accounts') {
          <p>{{ 'x.set.accountsText' | t }}</p>
          <ul class="list">@for (p of platforms(); track p.id) { @if (p.login_url) { <li class="row"><span><b>{{ p.name }}</b> <span class="muted small">{{ p.login_url }}</span></span><button class="btn small" (click)="signIn(p.id)">{{ 'x.set.signIn' | t }}</button></li> } }</ul>
          <p class="hint mono">{{ browserProfile() }}</p>
        }
        @case ('outlook') {
          <p class="notice subtle">{{ 'x.set.outlook.privacy' | t }}</p>
          @if (outlook(); as o) {
            <dl class="kv">
              <dt>{{ 'x.set.outlook.status' | t }}</dt><dd>@if (o.status.ok && o.status.running) { <span class="pill ok">Outlook {{ o.status.version }}</span> } @else { <span class="pill warn">{{ o.status.message || ('x.set.outlook.notRunning' | t) }}</span> }</dd>
              <dt>{{ 'x.set.outlook.account' | t }}</dt><dd>{{ o.status.account || '—' }} {{ o.status.account_type ? '(' + o.status.account_type + ')' : '' }}</dd>
              <dt>{{ 'x.set.outlook.folders' | t }}</dt><dd>@for (f of o.status.subfolders || []; track f.name) { <span class="pill" [class.ok]="f.exists" [class.warn]="!f.exists">{{ f.name }}</span> }</dd>
              <dt>{{ 'x.set.outlook.lastTest' | t }}</dt><dd>@if (o.self_test; as st) { <span class="pill" [class.ok]="st.ok" [class.warn]="!st.ok">{{ st.ok ? 'OK' : st.step }}</span> {{ st.at }} {{ st.error || '' }} } @else { — }</dd>
              <dt>{{ 'x.set.outlook.lastSync' | t }}</dt><dd>{{ o.last_sync || '—' }}</dd>
            </dl>
            <div class="actions">
              <button class="btn" (click)="outlookAction('folders')" [disabled]="busy()">{{ 'x.set.outlook.createFolders' | t }}</button>
              <button class="btn" (click)="outlookAction('self-test')" [disabled]="busy()">{{ 'x.set.outlook.selfTest' | t }}</button>
              <button class="btn" (click)="outlookAction('sync')" [disabled]="busy()">{{ 'x.set.outlook.sync' | t }}</button>
            </div>
            <p class="hint">{{ 'x.set.outlook.selfTestText' | t }}</p>
            @if (cfg(); as c) {
              <label class="check"><input type="checkbox" [checked]="c.outlook.enabled" (change)="c.outlook.enabled = $any($event.target).checked; saveCfg()" /> {{ 'x.set.outlook.enabled' | t }}</label>
              <label class="check"><input type="checkbox" [checked]="c.outlook.inbox_filter" (change)="c.outlook.inbox_filter = $any($event.target).checked; saveCfg()" /> {{ 'x.set.outlook.inboxFilter' | t }}</label>
              <p class="hint">{{ 'x.set.outlook.inboxFilterText' | t }}</p>
            }
          }
        }
        @case ('notifications') {
          @if (cfg(); as c) {
            <table class="compact"><thead><tr><th></th><th>{{ 'x.notif.inapp' | t }}</th><th>{{ 'x.notif.windows' | t }}</th></tr></thead><tbody>
              @for (k of notifTypes; track k) { <tr><td>{{ 'x.notif.types.' + k | t }}</td>
                <td><input type="checkbox" [checked]="c.notifications[k].inapp" (change)="c.notifications[k].inapp = $any($event.target).checked; saveCfg()" /></td>
                <td><input type="checkbox" [checked]="c.notifications[k].windows" (change)="c.notifications[k].windows = $any($event.target).checked; saveCfg()" /></td></tr> }
            </tbody></table>
          }
        }
        @case ('preferences') {
          <h3>{{ 'x.set.proposals' | t }}</h3><p class="hint">{{ 'x.set.proposalsText' | t }}</p>
          <button class="btn small" (click)="generate()" [disabled]="busy()">{{ 'x.set.generate' | t }}</button>
          <ul class="list">@for (p of proposals(); track p.id) {
            <li><b>{{ p.target }}</b> · <span class="mono">{{ p.path }}</span> <span class="pill subtle">{{ p.status }}</span>
              <div class="small">{{ 'x.set.old' | t }}: <span class="mono">{{ p.old_value ?? '—' }}</span> → {{ 'x.set.new' | t }}: <span class="mono">{{ p.new_value }}</span></div>
              <div class="small muted">{{ 'x.set.evidence' | t }}: {{ p.evidence }}</div>
              @if (p.status === 'pending') { <div class="actions"><button class="btn small primary" (click)="decide(p.id, 'approved')">{{ 'x.set.approveP' | t }}</button><button class="btn small" (click)="decide(p.id, 'rejected')">{{ 'x.set.rejectP' | t }}</button></div> }</li>
          } @empty { <li class="empty">{{ 'common.none' | t }}</li> }</ul>
          <h3>{{ 'x.set.answers' | t }}</h3><p class="hint">{{ 'x.set.answersText' | t }}</p>
          <table class="compact"><thead><tr><th>{{ 'x.set.question' | t }}</th><th>{{ 'x.set.answer' | t }}</th><th></th></tr></thead><tbody>
            @for (a of answers(); track a.id) { <tr><td>{{ a.question }} <span class="pill" [class.ok]="a.status === 'verified'" [class.warn]="a.status !== 'verified'">{{ (a.status === 'verified' ? 'x.set.verified' : 'x.set.missingA') | t }}</span></td>
              <td><input class="grow wide-input" [value]="a.answer || ''" #ans /></td><td><button class="btn small" (click)="saveAnswer(a, ans.value)">{{ 'common.save' | t }}</button></td></tr> }
            <tr><td><input [placeholder]="'x.set.question' | t" #nq /></td><td><input class="wide-input" [placeholder]="'x.set.answer' | t" #na /></td><td><button class="btn small" (click)="addAnswer(nq.value, na.value); nq.value = ''; na.value = ''">{{ 'x.set.addAnswer' | t }}</button></td></tr>
          </tbody></table>
        }
        @case ('security') {
          @if (auth.state(); as s) {
            <h3>{{ 'settings.security.session' | t }}</h3>
            <p>{{ (s.trusted ? 'settings.security.trusted' : 'settings.security.notTrusted') | t }} · {{ 'settings.security.idle' | t: { n: s.idle_minutes ?? 30 } }}</p>
          }
          <h3>{{ 'settings.security.devices' | t }}</h3>
          @if (devices().length) {
            <ul class="list">
              @for (d of devices(); track d.id) {
                <li class="row"><span><b>{{ d.label }}</b>@if (d.current) { <span class="pill">{{ 'settings.security.current' | t }}</span> }
                  <span class="muted small"> · {{ 'settings.security.lastUsed' | t: { d: i18n.date(iso(d.last_used)) } }} · {{ 'settings.security.expires' | t: { d: i18n.date(iso(d.expires)) } }}</span></span>
                  @if (d.revoked) { <span class="muted">{{ 'settings.security.revoked' | t }}</span> } @else { <button type="button" class="btn ghost small" (click)="revoke(d)">{{ 'settings.security.revoke' | t }}</button> }
                </li>
              }
            </ul>
          } @else { <p class="empty">{{ 'settings.security.noDevices' | t }}</p> }
          <div class="actions"><button type="button" class="btn ghost" (click)="signOutAll()">{{ 'settings.security.signOutAll' | t }}</button></div>
          <h3>{{ 'settings.security.changePassword' | t }}</h3>
          <form class="stack narrow-form" (submit)="$event.preventDefault(); changePassword()">
            <input type="password" autocomplete="new-password" [placeholder]="'settings.security.newPassword' | t" [value]="pw1()" (input)="pw1.set($any($event.target).value)" />
            <input type="password" autocomplete="new-password" [placeholder]="'settings.security.repeat' | t" [value]="pw2()" (input)="pw2.set($any($event.target).value)" />
            @if (msg()) { <p [class.error]="msgError()">{{ msg() }}</p> }
            <button type="submit" class="btn primary" [disabled]="!pw1() || !pw2()">{{ 'common.save' | t }}</button>
          </form>
          <h3>{{ 'settings.security.audit' | t }}</h3>
          <ul class="list small">@for (e of auditLog(); track $index) { <li><span class="mono">{{ i18n.date(iso(e.at)) }} {{ i18n.time(iso(e.at)) }}</span> {{ e.action }} <span class="muted">{{ e.detail }}</span></li> }</ul>
        }
        @case ('backups') {
          <p>{{ 'settings.backups.text' | t }}</p>
          @if (backups(); as b) {
            <p [class.error]="b.disk.low">{{ 'settings.backups.disk' | t: { free: b.disk.free_gb, total: b.disk.total_gb } }}@if (b.disk.low) { · {{ 'settings.backups.lowDisk' | t }} }</p>
            <div class="table-scroll"><table>
              <thead><tr><th>{{ 'settings.backups.file' | t }}</th><th>{{ 'settings.backups.reason' | t }}</th><th>{{ 'settings.backups.size' | t }}</th><th>{{ 'settings.backups.created' | t }}</th></tr></thead>
              <tbody>@for (x of b.tracker_backups.slice().reverse(); track x.file) { <tr><td class="mono small">{{ x.file }}</td><td>{{ x.reason }}</td><td>{{ (x.size / 1024).toFixed(0) }} KB</td><td>{{ x.created || i18n.date(x.modified) }}</td></tr> }</tbody>
            </table></div>
          }
          @if (recovery(); as r) {
            <div class="actions"><button class="btn primary" (click)="backupNow()" [disabled]="busy()">{{ 'x.set.backups.create' | t }}</button></div>
            <h3>{{ 'x.set.backups.tracker' | t }}</h3>
            <div class="table-scroll"><table class="compact"><tbody>@for (x of r.tracker.slice(0, 30); track x.file) {
              <tr><td class="mono small">{{ x.file }}</td><td class="small">{{ x.reason }}</td>
                <td><button class="btn small" (click)="verify('tracker', x.file)">{{ 'x.set.backups.verify' | t }}</button> <button class="btn small" (click)="testRestore(x.file)">{{ 'x.set.backups.testRestore' | t }}</button> <button class="btn small ghost" (click)="del('tracker', x.file)">{{ 'x.set.backups.del' | t }}</button></td></tr> }</tbody></table></div>
            <h3>{{ 'x.set.backups.snapshots' | t }}</h3>
            <ul class="list small">@for (x of r.snapshots.slice(0, 15); track x.name) { <li class="row"><span class="mono">{{ x.name }}</span><span>{{ x.reason || '' }} <button class="btn small" (click)="verify('snapshot', x.name)">{{ 'x.set.backups.verify' | t }}</button></span></li> }</ul>
            @if (trial(); as tr) {
              <div class="card subtle">
                <h3>{{ 'x.set.backups.testRestore' | t }}: {{ tr.backup }}</h3>
                @if (!tr.ok) { <p class="error">{{ tr.message }}</p> } @else {
                  <table class="compact"><thead><tr><th></th><th>{{ 'x.set.backups.countsNow' | t }}</th><th>{{ 'x.set.backups.countsAfter' | t }}</th></tr></thead><tbody>@for (k of countsOf(tr.counts_now); track k[0]) { <tr><td>{{ k[0] }}</td><td>{{ k[1] }}</td><td [class.error]="tr.counts_after_restore[k[0]] !== k[1]">{{ tr.counts_after_restore[k[0]] }}</td></tr> }</tbody></table>
                  @if (tr.applications_lost_by_restore.length) { <p class="error small">{{ 'x.set.backups.lost' | t }}: {{ tr.applications_lost_by_restore.join(', ') }}</p> }
                  @if (tr.status_changes_by_restore.length) { <p class="small">{{ 'x.set.backups.changes' | t }}: @for (c of tr.status_changes_by_restore; track $index) { {{ c.id || c.app_id }} {{ c.now || c.from }}→{{ c.after || c.to }}; } </p> }
                  <div class="row-form"><input class="grow" [placeholder]="'x.set.backups.typePhrase' | t: { p: tr.confirm_phrase }" #ph /><button class="btn danger" (click)="restore(tr.backup, ph.value)" [disabled]="busy()">{{ 'x.set.backups.restore' | t }}</button></div>
                }
              </div>
            }
            <h3>{{ 'x.set.backups.steps' | t }}</h3>
            <ol class="small">@for (s of r.recovery_steps; track $index) { <li>{{ s }}</li> }</ol>
            <p class="hint">{{ r.retention }}</p>
          }
        }
        @case ('system') {
          <h3>{{ 'settings.system.validation' | t }}</h3>
          <p class="muted">{{ 'settings.system.validationText' | t }}</p>
          @if (validation(); as v) {
            <p><span class="pill" [class.ok]="v.ok" [class.warn]="!v.ok">{{ (v.ok ? 'settings.system.passed' : 'settings.system.failed') | t }}</span></p>
            <ul class="list checks">@for (c of v.checks; track c.name) { <li><span [class.okc]="c.ok" [class.bad]="!c.ok">{{ c.info ? 'ℹ' : c.ok ? '✓' : '✗' }}</span> {{ c.name }} @if (c.detail) { <span class="muted small">({{ c.detail }})</span> }</li> }</ul>
            <h3>{{ 'settings.system.counts' | t }}</h3>
            <div class="chips">@for (e of countsOf(v.counts); track e[0]) { <span class="chip"><b>{{ e[1] }}</b> {{ e[0] }}</span> }</div>
          }
          @if (info(); as i) {
            <dl class="kv">
              <dt>{{ 'settings.system.agents' | t }}</dt><dd>{{ i.agents.join(', ') }}</dd>
              <dt>{{ 'settings.system.bind' | t }}</dt><dd class="mono">{{ i.bind }}</dd>
              <dt>{{ 'settings.system.node' | t }}</dt><dd class="mono">{{ i.node }}</dd>
            </dl>
          }
          @if (win(); as w) {
            <h3>{{ 'x.set.windows' | t }}</h3>
            <ul class="list checks"><li><span [class.okc]="w.startup_task" [class.bad]="!w.startup_task">{{ w.startup_task ? '✓' : '✗' }}</span> {{ 'x.set.startup' | t }} {{ w.startup_state ? '(' + w.startup_state + ')' : '' }}</li>
              <li><span [class.okc]="w.shortcut" [class.bad]="!w.shortcut">{{ w.shortcut ? '✓' : '✗' }}</span> {{ 'x.set.shortcut' | t }}</li></ul>
            <p class="hint">{{ 'x.set.installHint' | t }}</p><code>{{ w.install }}</code>
          }
        }
        @default { <p>{{ 'settings.' + section() + '.text' | t }}</p> }
      }
    </section>
  </div>`,
})
export class SettingsPage {
  protected i18n = inject(I18n);
  protected theme = inject(Theme);
  protected auth = inject(Auth);
  private api = inject(Api);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  protected sections = SECTIONS;
  protected notifTypes = NOTIF;
  protected startPages = ['command', 'applications', 'discovery', 'agents', 'statistics'];
  protected cfg = signal<any>(null); protected tasks = signal<any[]>([]); protected platforms = signal<any[]>([]); protected browserProfile = signal('');
  protected outlook = signal<any>(null); protected proposals = signal<any[]>([]); protected answers = signal<any[]>([]); protected recovery = signal<any>(null);
  protected trial = signal<any>(null); protected win = signal<any>(null); protected note = signal(''); protected noteErr = signal(false); protected busy = signal(false);
  protected themes: ThemeChoice[] = ['light', 'dark', 'system'];
  protected section = toSignal(this.route.paramMap.pipe(map((p) => (SECTIONS.includes(p.get('section') ?? '') ? p.get('section')! : 'general'))), { initialValue: 'general' });
  protected info = signal<any>(null);
  protected devices = signal<Device[]>([]);
  protected auditLog = signal<{ at: number; action: string; detail: string }[]>([]);
  protected backups = signal<{ disk: any; tracker_backups: Backup[] } | null>(null);
  protected validation = signal<{ ok: boolean; checks: Check[]; counts: Record<string, number> } | null>(null);
  protected pw1 = signal(''); protected pw2 = signal(''); protected msg = signal(''); protected msgError = signal(false);

  constructor() {
    effect(() => { const s = this.section(); queueMicrotask(() => this.loadFor(s)); });
  }
  private async loadFor(s: string) {
    try {
      if (s === 'general' || s === 'system') this.info.set(await this.api.get('/api/system/info'));
      if (s === 'system') this.validation.set(await this.api.get('/api/system/validation'));
      if (s === 'security') { this.devices.set((await this.api.get<{ devices: Device[] }>('/api/security/devices')).devices); this.auditLog.set((await this.api.get<any>('/api/security/audit')).events.slice(0, 20)); }
      if (s === 'backups') { this.backups.set(await this.api.get('/api/system/backups')); this.recovery.set(await this.api.get('/api/backups')); }
      if (['general', 'notifications', 'outlook'].includes(s)) this.cfg.set(await this.api.get('/api/settings'));
      if (s === 'schedule') this.tasks.set((await this.api.get<any>('/api/agents')).tasks);
      if (s === 'platforms' || s === 'accounts') { const p = await this.api.get<any>('/api/platforms'); this.platforms.set(p.platforms); this.browserProfile.set(p.browser_profile); }
      if (s === 'outlook') this.outlook.set(await this.api.get('/api/outlook/status'));
      if (s === 'preferences') { this.proposals.set((await this.api.get<any>('/api/proposals')).proposals); this.answers.set((await this.api.get<any>('/api/answers')).answers); }
      if (s === 'system') this.win.set(await this.api.get('/api/system/windows'));
    } catch { /* 401 handled by the shell */ }
  }
  private async act(fn: () => Promise<any>, ok?: (r: any) => string) {
    this.busy.set(true); this.note.set('');
    try { const r = await this.auth.sensitive(fn); if (r) { this.note.set(ok ? ok(r) : this.i18n.t('x.set.saved')); this.noteErr.set(r?.ok === false); } }
    catch (e: any) { this.note.set(e?.message ?? 'error'); this.noteErr.set(true); }
    finally { this.busy.set(false); await this.loadFor(this.section()); }
  }
  saveCfg() { return this.act(() => this.api.post('/api/settings', this.cfg())); }
  signIn(id: string) { return this.act(() => this.api.post(`/api/accounts/${id}/open`), (r) => r.note); }
  outlookAction(a: string) { return this.act(() => this.api.post(a === 'sync' ? '/api/mail/sync' : `/api/outlook/${a}`), (r) => JSON.stringify(r).slice(0, 400)); }
  generate() { return this.act(() => this.api.post('/api/proposals/generate'), (r) => JSON.stringify(r).slice(0, 300)); }
  decide(id: number, decision: string) { return this.act(() => this.api.post(`/api/proposals/${id}/decide`, { decision })); }
  saveAnswer(a: any, value: string) { return this.act(() => this.api.post(`/api/answers/${a.id}`, { ...a, answer: value || null })); }
  addAnswer(q: string, a: string) { if (q.trim()) return this.act(() => this.api.post('/api/answers', { question: q, answer: a || null })); return; }
  backupNow() { return this.act(() => this.api.post('/api/backups', { reason: 'manual-jobpilot' }), (r) => `${r.ok ? '✓' : '✗'} ${r.tracker.file}`); }
  verify(kind: string, name: string) { return this.act(() => this.api.post('/api/backups/verify', { kind, name }), (r) => `${name}: ${r.ok ? this.i18n.t('x.set.backups.ok') : this.i18n.t('x.set.backups.bad')}`); }
  async testRestore(name: string) { this.busy.set(true); try { this.trial.set(await this.api.post('/api/backups/test-restore', { name })); } catch (e: any) { this.note.set(e?.message); this.noteErr.set(true); } finally { this.busy.set(false); } }
  restore(name: string, phrase: string) { return this.act(() => this.api.post('/api/backups/restore', { name, phrase }), (r) => `${r.restored_from} · ${r.undo}`).then(() => this.trial.set(null)); }
  del(kind: string, name: string) { const p = prompt(this.i18n.t('x.set.backups.typePhrase', { p: 'DELETE ' + name })); if (p) return this.act(() => this.api.post('/api/backups/delete', { kind, name, phrase: p })); return; }
  iso(ms: number | null) { return ms ? new Date(ms).toISOString() : ''; }
  countsOf(c: Record<string, number>) { return Object.entries(c); }
  async revoke(d: Device) {
    const r = await this.auth.sensitive(() => this.api.post(`/api/security/devices/${d.id}/revoke`));
    if (r) { if (d.current) { this.router.navigate(['/login']); return; } this.loadFor('security'); }
  }
  async signOutAll() { await this.auth.logout(true); this.router.navigate(['/login']); }
  async changePassword() {
    this.msg.set(''); this.msgError.set(false);
    if (this.pw1() !== this.pw2()) { this.msg.set(this.i18n.t('settings.security.mismatch')); this.msgError.set(true); return; }
    try {
      const r = await this.auth.sensitive(() => this.api.post('/api/auth/password', { new_password: this.pw1() }));
      if (r) { this.pw1.set(''); this.pw2.set(''); alert(this.i18n.t('settings.security.changed')); this.router.navigate(['/login']); }
    } catch (e: any) { this.msg.set(e?.message ?? ''); this.msgError.set(true); }
  }
}
