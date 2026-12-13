// Indeed job-alert parsing and lead bookkeeping (2026-12-13). Synthetic HTML in the two layouts Indeed uses.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { parseAlert, ingestAlerts, closeLead, readLeads } from '../server/indeed.mjs';

const card = (href, title, ...lines) => `<tr><td><a href="${href}">${title}</a></td></tr>` + lines.map(l => `<tr><td>${l}</td></tr>`).join('');
const NEW = '<html><style>.x{}</style><body><div style="display:none">preview</div>' +
  card('https://it.indeed.com/rc/clk/dl?jk=abc123def4567890&amp;from=ja', 'Backend Developer .NET', 'Acme Srl', 'Bari, Puglia', '30.000 &euro; all&#39;anno', '2 giorni fa') +
  card('https://it.indeed.com/pagead/clk/dl?mo=r&amp;ad=SECRET', 'Flutter Developer', 'Beta SpA', 'Milano, Lombardia', '1 giorno fa') + '</body></html>';
const OLD = card('https://it.indeed.com/pagead/clk/dl?mo=r&amp;ad=X', 'Senior .NET Developer', 'Gamma Italia 4.1 - Venezia, Veneto', '30.000 € - 40.000 € all\'anno', '3 giorni fa');

test('Indeed alert: cards parsed in both layouts, tracking links never kept', () => {
  const a = parseAlert(NEW);
  assert.deepEqual(a.map(j => [j.jk, j.title, j.company, j.location]), [['abc123def4567890', 'Backend Developer .NET', 'Acme Srl', 'Bari, Puglia'], ['', 'Flutter Developer', 'Beta SpA', 'Milano, Lombardia']]);
  const b = parseAlert(OLD);
  assert.equal(b[0].company, 'Gamma Italia'); assert.equal(b[0].location, 'Venezia, Veneto'); assert.match(b[0].salary, /30\.000/);
});

test('Indeed alert: leads deduplicated across mails, only alert senders read, closing needs a vacancy or a reason', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jp-indeed-')), 'leads.json');
  const tracker = { Vacancies: [{ url: 'https://x/viewjob?jk=abc123def4567890', company_key: 'acme', title: 'x' }] };
  const mails = [{ message_id: 'm1', from: 'donotreply@jobalert.indeed.com', received: '2026-12-13T10:00:00', subject: 'alert', html: NEW },
    { message_id: 'm2', from: 'donotreply@jobalert.indeed.com', received: '2026-12-14T10:00:00', subject: 'alert', html: NEW + OLD },
    { message_id: 'm3', from: 'login@indeed.com', subject: 'code', html: NEW }];
  const r = ingestAlerts(mails, tracker, { file });
  assert.deepEqual(r, { mails_read: 2, new_leads: 2, open_leads: 2 });
  assert.equal(ingestAlerts(mails, tracker, { file }).mails_read, 0);
  const leads = readLeads(file).leads;
  assert.equal(leads.find(l => l.jk === 'abc123def4567890').status, 'in-tracker');
  assert.ok(!JSON.stringify(leads).includes('SECRET'));
  const flutter = leads.find(l => l.title === 'Flutter Developer');
  assert.throws(() => closeLead(flutter.key, { status: 'recorded' }, file));
  assert.throws(() => closeLead(flutter.key, { status: 'skipped' }, file));
  assert.equal(closeLead(flutter.key, { status: 'recorded', vacancy_id: 'V-0999' }, file).vacancy_id, 'V-0999');
});
