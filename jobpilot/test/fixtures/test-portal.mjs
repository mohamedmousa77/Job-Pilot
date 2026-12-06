// Local test application portal (a permitted test environment, not a real employer). Used to prove the browser
// execution path end to end: fill fields, upload the CV, tick a confirmed declaration, submit, read the receipt.
//   mode: 'ok' | 'captcha' | 'no-receipt' | 'login'
import http from 'node:http';
export function startTestPortal({ mode = 'ok' } = {}) {
  const submissions = [];
  const form = (m) => `<!doctype html><html><body><h1>Test Employer - Apply</h1>
${m === 'captcha' ? '<div class="g-recaptcha">captcha</div>' : ''}${m === 'login' ? '<div id="login-required">Please sign in</div>' : ''}
<form id="f" method="post" action="/test-portal/submit" enctype="multipart/form-data">
<input id="full_name" name="full_name" required><input id="email" name="email" type="email" required><input id="phone" name="phone">
<textarea id="cover_letter" name="cover_letter"></textarea><input id="start_date" name="start_date">
<input id="cv" name="cv" type="file" accept=".pdf" required>
<label><input id="privacy" name="privacy" type="checkbox" required> I accept the privacy notice</label>
<button id="submit" type="submit">Send application</button></form></body></html>`;
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url.startsWith('/test-portal/apply')) { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(form(mode)); }
    if (req.method === 'POST' && req.url === '/test-portal/submit') {
      const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('latin1');
        const field = (n) => (raw.match(new RegExp(`name="${n}"\r\n\r\n([^]*?)\r\n--`)) || [])[1] || null;
        const file = (raw.match(/name="cv"; filename="([^"]*)"/) || [])[1] || null;
        const s = { full_name: field('full_name'), email: field('email'), phone: field('phone'), cover_letter: field('cover_letter'), privacy: field('privacy'), cv_filename: file, cv_is_pdf: raw.includes('%PDF-') };
        submissions.push(s); api.raw = raw;
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(mode === 'no-receipt' ? '<html><body>Thanks</body></html>' : `<html><body><div id="receipt">Application received. Receipt TP-${100000 + submissions.length}</div></body></html>`);
      }); return;
    }
    res.writeHead(404); res.end();
  });
  const api = {};
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(Object.assign(api, { url: `http://127.0.0.1:${server.address().port}/test-portal/apply`, submissions, setMode: (m) => { mode = m; }, close: () => new Promise(c => server.close(c)) }))));
}
