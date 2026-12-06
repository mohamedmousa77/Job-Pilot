// Builds the IT and EN CV proposals from ONE source (profile/cv/cv-content.mjs):
//   profile/proposals/CV_<L>_2026-12_mid.proposal.md   (plain text, for review)
//   profile/proposals/pdf/CV_<L>_2026-12_mid.proposal.pdf (+ .html)  (build output)
//   profile/cv/approved/CV_<L>_2026-12_mid.{pdf,md}  (only when VERSION.approved is set AND all checks pass)
// then extracts the PDF text with pdftotext and runs ATS / consistency checks.
// Usage: node tools/build-cv.mjs [--no-pdf]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const C0 = await import(pathToFileURL(path.join(ROOT, 'profile/cv/cv-content.mjs')).href);
// Tailored variant (JobPilot): CV_TAILOR=<json file> {lang, out, name, skills_order[], omit_skill_groups[], bullets_order{expIndex:[...]}}.
// It may only REORDER or OMIT approved content: no text is added or changed. Approved base CVs are never written in this mode.
const TAILOR = process.env.CV_TAILOR ? JSON.parse(fs.readFileSync(process.env.CV_TAILOR, 'utf8')) : null;
function tailor(base, T) {
  const c = { ...base };
  const order = (arr, idx = []) => { const seen = new Set(); const out = []; for (const i of idx) if (Number.isInteger(i) && arr[i] && !seen.has(i)) { seen.add(i); out.push(i); } arr.forEach((_, i) => { if (!seen.has(i)) out.push(i); }); return out; };
  c.skills = order(base.skills, T.skills_order).filter((i) => !(T.omit_skill_groups || []).includes(i)).map((i) => base.skills[i]);
  c.experience = base.experience.map((e, k) => (T.bullets_order && T.bullets_order[k] ? { ...e, bullets: order(e.bullets, T.bullets_order[k]).map((i) => e.bullets[i]) } : e));
  return c;
}
const C = TAILOR ? tailor(C0, TAILOR) : C0;
const OUT = path.join(ROOT, 'profile/proposals');
const PDFDIR = path.join(OUT, 'pdf');
const LANGS = TAILOR ? [TAILOR.lang] : ['it', 'en'];
const MONTHS = {
  it: ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
};
const PRESENT = { it: 'oggi', en: 'present' };
const t = (v, L) => (v && typeof v === 'object' && !Array.isArray(v) ? v[L] : v);
const d = (x, L) => (x === 'present' ? PRESENT[L] : x.length === 2 ? `${MONTHS[L][x[1] - 1]} ${x[0]}` : String(x[0]));
const range = (e, L) => `${d(e.start, L)} – ${d(e.end, L)}`;
const meta = (e, L) => [t(e.org, L), t(e.place, L), t(e.mode, L), range(e, L)].filter(Boolean).join(' | ');
const techLine = (e, L) => (e.project ? `${t(C.headings.project, L)}: ${t(e.project, L)} (${e.tech.join(', ')})` : e.tech ? `${t(C.headings.tech, L)}: ${e.tech.join(', ')}` : null);
const H = (k, L) => t(C.headings[k], L).toUpperCase();

// ---------- plain text / markdown ----------
function text(L) {
  const o = [];
  const h = C.header;
  o.push(h.name.toUpperCase(), `${t(h.title, L)} (${h.stack})`, '');
  o.push(`${t(h.location, L)} | ${h.phone} | ${h.email}`);
  o.push(h.links.map(([k, v]) => `${k}: ${v}`).join(' | '));
  o.push(t(h.availability, L), '');
  o.push(H('profile', L), t(C.profile, L), '');
  o.push(H('skills', L));
  for (const g of C.skills) o.push(`${t(g.label, L)}: ${g.items.map((i) => t(i, L)).join(', ')}`);
  o.push('');
  const block = (e) => {
    o.push(t(e.title, L), meta(e, L));
    const tl = techLine(e, L); if (tl) o.push(tl);
    for (const b of e.bullets) o.push(`- ${t(b, L)}`);
    o.push('');
  };
  o.push(H('experience', L), ''); C.experience.forEach(block);
  o.push(H('other', L), ''); C.other.forEach(block);
  o.push(H('education', L));
  for (const e of C.education) o.push(t(e.title, L), [t(e.org, L), t(e.place, L), range(e, L), t(e.note, L)].filter(Boolean).join(' | '), '');
  o.push(H('languages', L), t(C.languages, L), '', t(C.consent, L));
  return o.join('\n') + '\n';
}

// ---------- HTML (ATS: one column, real text, standard headings, no tables/images) ----------
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function html(L) {
  const h = C.header;
  const sec = (k, body) => `<section><h2>${esc(t(C.headings[k], L))}</h2>${body}</section>`;
  const job = (e) => {
    const tl = techLine(e, L);
    return `<div class="job"><h3>${esc(t(e.title, L))}</h3><p class="meta">${esc(meta(e, L))}</p>${tl ? `<p class="tech">${esc(tl)}</p>` : ''}<ul>${e.bullets.map((b) => `<li>${esc(t(b, L))}</li>`).join('')}</ul></div>`;
  };
  return `<!DOCTYPE html><html lang="${L}"><head><meta charset="utf-8"><title>${esc(h.name)} - CV (${L.toUpperCase()})</title>
<style>
@page{size:A4;margin:14mm 15mm 14mm 15mm}
*{box-sizing:border-box}
body{font-family:Calibri,Arial,sans-serif;font-size:10.2pt;line-height:1.32;color:#111;margin:0}
h1{font-size:20pt;margin:0;letter-spacing:.5px}
.title{font-size:12pt;font-weight:bold;color:#1f3a5f;margin:2px 0 4px}
.contact{margin:0;font-size:9.6pt}
a{color:#1f3a5f;text-decoration:none}
h2{font-size:11pt;text-transform:uppercase;letter-spacing:.6px;color:#1f3a5f;border-bottom:1px solid #1f3a5f;margin:11px 0 5px;padding-bottom:1px}
h3{font-size:10.4pt;margin:7px 0 0}
p{margin:0 0 2px}
.meta{font-style:italic;color:#333}
.tech{color:#333}
ul{margin:2px 0 0 0;padding-left:15px}
li{margin:0 0 1.5px}
.skills p{margin:0 0 1.5px}
.job,.edu{break-inside:avoid}
.consent{font-size:8pt;color:#444;margin-top:10px}
</style></head><body>
<header><h1>${esc(h.name.toUpperCase())}</h1>
<p class="title">${esc(t(h.title, L))} (${esc(h.stack)})</p>
<p class="contact">${esc(t(h.location, L))} | ${esc(h.phone)} | <a href="mailto:${h.email}">${esc(h.email)}</a></p>
<p class="contact">${h.links.map(([k, v]) => `${esc(k)}: <a href="${v}">${esc(v)}</a>`).join(' | ')}</p>
<p class="contact">${esc(t(h.availability, L))}</p></header>
${sec('profile', `<p>${esc(t(C.profile, L))}</p>`)}
${sec('skills', `<div class="skills">${C.skills.map((g) => `<p><b>${esc(t(g.label, L))}:</b> ${esc(g.items.map((i) => t(i, L)).join(', '))}</p>`).join('')}</div>`)}
${sec('experience', C.experience.map(job).join(''))}
${sec('other', C.other.map(job).join(''))}
${sec('education', C.education.map((e) => `<div class="edu"><h3>${esc(t(e.title, L))}</h3><p class="meta">${esc([t(e.org, L), t(e.place, L), range(e, L), t(e.note, L)].filter(Boolean).join(' | '))}</p></div>`).join(''))}
${sec('languages', `<p>${esc(t(C.languages, L))}</p>`)}
<p class="consent">${esc(t(C.consent, L))}</p>
</body></html>`;
}

// ---------- checks ----------
const norm = (s) => s.replace(/\s+/g, ' ').trim();
function checks(L, extracted, problems) {
  const x = norm(extracted);
  const need = new Set();
  need.add(t(C.header.title, L)); need.add(C.header.email); need.add(C.header.phone);
  C.header.links.forEach(([, v]) => need.add(v));
  Object.keys(C.headings).filter((k) => !['tech', 'project'].includes(k)).forEach((k) => need.add(H(k, L)));
  C.skills.forEach((g) => { need.add(t(g.label, L)); g.items.forEach((i) => need.add(t(i, L))); });
  for (const e of [...C.experience, ...C.other]) {
    need.add(t(e.title, L)); need.add(range(e, L)); (e.tech || []).forEach((k) => need.add(k));
    e.bullets.forEach((b) => need.add(t(b, L)));
  }
  C.education.forEach((e) => { need.add(t(e.title, L)); need.add(t(e.org, L)); need.add(range(e, L)); });
  for (const n of need) if (!x.toUpperCase().includes(norm(n).toUpperCase())) problems.push(`[${L}] PDF text is missing or splits: "${n.slice(0, 80)}"`);
  // split-token patterns seen in the old PDFs ("Angular 1 7+", "201 8", "1 0+")
  for (const re of [/\b20\d \d\b/, /\b1 [0-9]\+/, /\b1 7\+/, /[a-z][A-Z][a-z]+Angular/, /\uFFFD/, /DA COMPLETARE|TO CONFIRM|DA CONFERMARE|\[TODO/])
    if (re.test(x)) problems.push(`[${L}] suspicious text in PDF: ${re}`);
  for (const bad of ['Senior', '5+ anni', '5+ years', 'production-ready', 'Kubernetes', 'Terraform', 'AWS', 'Laurea', "Bachelor", '1978', 'Nascita', 'DOB'])
    if (x.includes(bad)) problems.push(`[${L}] forbidden claim in PDF: ${bad}`);
  for (const p of C.pending || []) if (x.includes(p)) problems.push(`[${L}] held-back / removed claim in PDF: ${p}`);
  C.education.forEach((e) => { if (e.note && !x.includes(t(e.note, L))) problems.push(`[${L}] education note missing: ${t(e.note, L)}`); });
  if (!x.includes(norm(t(C.languages, L)))) problems.push(`[${L}] language levels missing or altered`);
  // duplicated lines (longer than 25 chars) would mean repeated text
  const seen = new Set();
  for (const ln of extracted.split(/\r?\n/).map((s) => s.trim()).filter((s) => s.length > 25)) { if (seen.has(ln)) problems.push(`[${L}] duplicated line: ${ln.slice(0, 60)}`); seen.add(ln); }
}
// most recent experience first (by end date, then start date)
function chronology(problems) {
  const key = (x) => (x === 'present' ? 999912 : x[0] * 100 + (x[1] || 12));
  C.experience.forEach((e, i) => { const n = C.experience[i + 1]; if (n && (key(n.end) > key(e.end) || (key(n.end) === key(e.end) && key(n.start) > key(e.start)))) problems.push(`experience out of order: "${t(n.title, 'en')}" after "${t(e.title, 'en')}"`); });
  // the two freelance .NET engagements must not overlap (confirmed: microservices end Apr 2024, finance app starts Jun 2024)
  const ms = C.experience.find((e) => /microservices/.test(t(e.title, 'en'))), fa = C.experience.find((e) => /finance/.test(t(e.title, 'en')));
  if (ms && fa && key(ms.end) >= key(fa.start)) problems.push('freelance microservices and finance app overlap');
}
function parity(problems) {
  // structural parity between languages (same number of entries/bullets/techs, same dates in numeric form)
  const sig = (L) => JSON.stringify({
    skills: C.skills.map((g) => g.items.length),
    exp: [...C.experience, ...C.other].map((e) => [e.start, e.end, (e.tech || []).join(), e.bullets.map((b) => (t(b, L) ? 1 : 0))]),
    edu: C.education.map((e) => [e.start, e.end, t(e.org, L)]),
  });
  if (sig('it') !== sig('en')) problems.push('IT/EN structure differs');
  const walk = (v, p) => { if (v && typeof v === 'object' && !Array.isArray(v) && ('it' in v || 'en' in v)) { if (!v.it || !v.en) problems.push(`missing translation at ${p}`); return; } if (v && typeof v === 'object') for (const [k, w] of Object.entries(v)) walk(w, `${p}.${k}`); };
  walk({ header: C.header, headings: C.headings, profile: C.profile, skills: C.skills, experience: C.experience, other: C.other, education: C.education, languages: C.languages, consent: C.consent }, 'cv');
  const nums = (L) => (t(C.profile, L).match(/\d+/g) || []).join(',') + '|' + [...C.experience, ...C.other].flatMap((e) => e.bullets.map((b) => (t(b, L).match(/\d+/g) || []).join(','))).join('|');
  if (nums('it') !== nums('en')) problems.push(`figures differ between IT and EN:\n  it ${nums('it')}\n  en ${nums('en')}`);
}

// ---------- main ----------
const problems = [];
if (!TAILOR) parity(problems);
chronology(problems);
fs.mkdirSync(PDFDIR, { recursive: true });
const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find((p) => fs.existsSync(p));
const pdftotext = ['C:/Program Files/Git/mingw64/bin/pdftotext.exe'].find((p) => fs.existsSync(p)) || 'pdftotext';
const report = [];
for (const L of LANGS) {
  const v = C.VERSION[L];
  const hdr = `# ${v} (${C.VERSION.revision}) — ${C.VERSION.approved ? `APPROVED by Mohamed on ${C.VERSION.approved}` : "PROPOSAL, needs Mohamed's approval"}\n\n> Generated by tools/build-cv.mjs from profile/cv/cv-content.mjs (single source for IT and EN). Do not edit by hand. Draft PDF: profile/proposals/pdf/${v}.proposal.pdf\n\n---\n\n`;
  const body = text(L);
  if (TAILOR) { fs.mkdirSync(path.dirname(TAILOR.out), { recursive: true }); fs.writeFileSync(TAILOR.out.replace(/.pdf$/, '.md'), `# ${TAILOR.name}: tailored from ${v} (${C.VERSION.revision}, approved ${C.VERSION.approved}); approved content reordered/omitted only. Needs approval with its application.

---

` + body); }
  else fs.writeFileSync(path.join(OUT, `${v}.proposal.md`), hdr + body);
  if (process.argv.includes('--no-pdf')) continue;
  const htmlFile = TAILOR ? TAILOR.out.replace(/.pdf$/, '.html') : path.join(PDFDIR, `${v}.proposal.html`);
  const pdfFile = TAILOR ? TAILOR.out : path.join(PDFDIR, `${v}.proposal.pdf`);
  fs.writeFileSync(htmlFile, html(L));
  if (!edge) { problems.push('no Edge/Chrome found for PDF'); continue; }
  try { fs.unlinkSync(pdfFile); } catch {}
  const prof = path.join(process.env.TEMP || ROOT, `cvbuild-edge-${process.pid}`);
  execFileSync(edge, ['--headless=new', '--disable-gpu', '--no-pdf-header-footer', `--user-data-dir=${prof}`, `--print-to-pdf=${pdfFile}`, pathToFileURL(htmlFile).href], { stdio: 'ignore', timeout: 120000 });
  try { fs.rmSync(prof, { recursive: true, force: true }); } catch {}
  if (!fs.existsSync(pdfFile)) { problems.push(`[${L}] PDF not produced`); continue; }
  // -raw = content-stream order, i.e. what ATS parsers read (xpdf's default mode joins paragraph lines, which hides line structure)
  const txt = execFileSync(pdftotext, ['-raw', '-enc', 'UTF-8', pdfFile, '-'], { encoding: 'utf8' });
  // reading order: every section heading must appear once, in the source order, each on its own line
  const lines = txt.split(/\r?\n/).map((s) => s.trim());
  const order = ['profile', 'skills', 'experience', 'other', 'education', 'languages'].map((k) => lines.indexOf(H(k, L)));
  if (order.some((i) => i < 0) || order.some((i, n) => n && i <= order[n - 1])) problems.push(`[${L}] section headings missing, merged or out of order: ${order}`);
  for (const e of [...C.experience, ...C.other]) {
    const i = lines.indexOf(t(e.title, L));
    if (i < 0 || lines[i + 1] !== meta(e, L)) problems.push(`[${L}] title/date line not clean for "${t(e.title, L)}"`);
  }
  if (!TAILOR) fs.writeFileSync(path.join(PDFDIR, `${v}.proposal.extracted.txt`), txt);
  const pages = txt.split('\f').filter((p) => p.trim()).length;
  checks(L, txt, problems);
  report.push(`${L.toUpperCase()}: ${path.relative(ROOT, pdfFile)} · ${pages} page(s) · ${fs.statSync(pdfFile).size} bytes`);
}
console.log(report.join('\n'));
console.log(problems.length ? `CHECKS FAILED (${problems.length}):\n- ${problems.join('\n- ')}` : 'ALL CHECKS PASSED: IT/EN parity, every heading/date/technology/bullet present in the extracted PDF text, no split tokens, no forbidden claims, no placeholders.');
if (!TAILOR && !problems.length && C.VERSION.approved && !process.argv.includes('--no-pdf')) {
  const APP = path.join(ROOT, 'profile/cv/approved');
  fs.mkdirSync(APP, { recursive: true });
  // The approved PDFs are fingerprinted (approvals, e-mail attachments): a rebuild of the SAME text must never replace
  // their bytes (a new PDF has new timestamps). Only a changed text (a new approved version) writes new copies.
  const written = [];
  for (const L of LANGS) {
    const v = C.VERSION[L];
    const mdNew = fs.readFileSync(path.join(OUT, `${v}.proposal.md`), 'utf8');
    const mdOld = path.join(APP, `${v}.md`);
    if (fs.existsSync(mdOld) && fs.existsSync(path.join(APP, `${v}.pdf`)) && fs.readFileSync(mdOld, 'utf8') === mdNew) continue;
    fs.copyFileSync(path.join(PDFDIR, `${v}.proposal.pdf`), path.join(APP, `${v}.pdf`));
    fs.copyFileSync(path.join(OUT, `${v}.proposal.md`), path.join(APP, `${v}.md`));
    written.push(v);
  }
  console.log(written.length ? `APPROVED COPIES WRITTEN: profile/cv/approved/ (${written.join(', ')})` : 'Approved copies unchanged (same approved text): existing files kept byte-for-byte.');
}
process.exit(problems.length ? 1 : 0);
