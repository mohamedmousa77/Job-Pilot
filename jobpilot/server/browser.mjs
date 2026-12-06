// A visible Microsoft Edge window driven over the DevTools protocol (no extra dependency, no Playwright).
// It uses JobPilot's OWN persistent browser profile (data/jobpilot/browser-profile): Mohamed signs in to a portal
// there once (Settings > Accounts) and the session cookies stay in that profile. JobPilot never stores passwords,
// never solves CAPTCHAs and never bypasses MFA: when one appears, the run stops and says so.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p => fs.existsSync(p));
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });

let instance = null; // { proc, port, profile }

export async function ensureBrowser(cfg, { headless = false } = {}) {
  if (!EDGE) throw new Error('Microsoft Edge was not found.');
  const profile = cfg.browserProfile || path.join(cfg.dataDir, 'browser-profile');
  if (instance && instance.proc.exitCode === null && instance.profile === profile) {
    try { await (await fetch(`http://127.0.0.1:${instance.port}/json/version`)).json(); return instance; } catch { /* restart below */ }
  }
  fs.mkdirSync(profile, { recursive: true });
  const port = await freePort();
  const args = [`--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--disable-features=msEdgeSidebarV2', 'about:blank'];
  if (headless || cfg.browserHeadless) args.unshift('--headless=new');
  const proc = spawn(EDGE, args, { stdio: 'ignore', windowsHide: false });
  for (let i = 0; i < 60; i++) { try { await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); instance = { proc, port, profile }; return instance; } catch { await sleep(250); } }
  proc.kill(); throw new Error('Edge did not start (is the JobPilot browser profile open in another Edge window?).');
}
export function closeBrowser() { if (instance) { try { instance.proc.kill(); } catch { /* ignore */ } instance = null; } }

// One tab, controlled over its own WebSocket.
export async function openTab(cfg, url, opts = {}) {
  const b = await ensureBrowser(cfg, opts);
  const t = await (await fetch(`http://127.0.0.1:${b.port}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('DevTools connection failed')); });
  let id = 0; const pending = new Map(); const events = [];
  ws.onmessage = (m) => { const j = JSON.parse(m.data); if (j.id && pending.has(j.id)) { pending.get(j.id)(j); pending.delete(j.id); } else if (j.method) events.push(j); };
  const cmd = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, (j) => (j.error ? rej(new Error(`${method}: ${j.error.message}`)) : res(j.result))); ws.send(JSON.stringify({ id: i, method, params })); });
  await cmd('Page.enable'); await cmd('Runtime.enable'); await cmd('DOM.enable');
  const tab = {
    id: t.id, cmd, events,
    async go(u) { await cmd('Page.navigate', { url: u }); await tab.waitLoad(); },
    async waitLoad(ms = 20000) { const end = Date.now() + ms; while (Date.now() < end) { if ((await tab.eval('document.readyState')) === 'complete') return true; await sleep(200); } return false; },
    async eval(expr) { const r = await cmd('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result?.value; },
    async exists(sel) { return !!(await tab.eval(`!!document.querySelector(${JSON.stringify(sel)})`)); },
    async waitFor(sel, ms = 15000) { const end = Date.now() + ms; while (Date.now() < end) { if (await tab.exists(sel)) return true; await sleep(250); } return false; },
    async fill(sel, value) {
      return tab.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; const p = Object.getOwnPropertyDescriptor(e.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : e.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype, 'value'); p.set.call(e, ${JSON.stringify(String(value))}); e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    },
    async check(sel) { return tab.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; if (!e.checked) e.click(); return e.checked; })()`); },
    async click(sel) { return tab.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`); },
    async setFile(sel, file) {
      const doc = await cmd('DOM.getDocument', { depth: 0 });
      const n = await cmd('DOM.querySelector', { nodeId: doc.root.nodeId, selector: sel });
      if (!n.nodeId) return false;
      await cmd('DOM.setFileInputFiles', { nodeId: n.nodeId, files: [path.resolve(file)] });
      return true;
    },
    async text(sel = 'body') { return tab.eval(`(document.querySelector(${JSON.stringify(sel)})?.innerText || '').slice(0, 4000)`); },
    async screenshot(file) { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Buffer.from(r.data, 'base64')); return file; },
    async url() { return tab.eval('location.href'); },
    async close() { try { ws.close(); await fetch(`http://127.0.0.1:${b.port}/json/close/${t.id}`); } catch { /* ignore */ } },
  };
  if (url) await tab.go(url);
  return tab;
}

// Does the page show a CAPTCHA / bot challenge? We stop; we never try to solve one.
export const CAPTCHA_PROBE = `!!document.querySelector('iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="turnstile"], .g-recaptcha, .h-captcha, .cf-turnstile, #captcha, [name="captcha"]') || /verify you are human|non sono un robot|i'm not a robot|captcha/i.test(document.body?.innerText || '')`;
