// Quick Reports: the Dakota app's Reports, made by the Extensiv worker
// (dkta-extensiv-worker, /api/report) and turned into a PDF here, so they
// land in the document list and print like any other document.
//
// The worker only answers with this app's own key (its Vercel env var
// EXTENSIV_DESK_REPORT_SECRET, separate from the Dakota app's key).
// It is kept encrypted with the OS keychain (Electron safeStorage) in the
// app's data folder, read only in this process, and never sent to a page:
// the settings window can set or clear it but never read it back.
//
// The worker's HTML is untrusted: it is rendered in a hidden window with
// JavaScript off, its own throwaway session, and every request that isn't
// the page itself blocked. Only the PDF of it leaves that window.
const { app, BrowserWindow, safeStorage, session } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const KEY_FILE = () => path.join(app.getPath('userData'), 'report-key.bin');

// The reports the worker makes (its api/report.js), what each one takes, and
// how it files. Only these parameters go to the worker, and only in these
// shapes; `need` names the ones that must be there.
const NUMBER = /^\d{1,12}$/;
const CUSTOMER = /^\d{1,12}$/;
const TEXT = /^[^\x00-\x1f\x7f]{1,64}$/; // a Pallet ID, lot or serial: any printable text

const REPORTS = {
  'view-transaction': {
    label: 'Transaction Summary', docType: 'transactionSummary',
    params: { number: NUMBER, billing: /^0$/ },
    need: { number: 'Enter a Transaction #.' },
    name: (q) => `Transaction ${q.get('number')}`,
  },
  'mu-label': {
    label: 'MU Label', docType: 'muLabel',
    params: { from: /^\d{1,20}$/, to: /^\d{1,20}$/, serials: /^1$/, portrait: /^1$/ },
    need: { from: 'Enter an MU label #.' },
    name: (q) => `MU Label ${q.get('from')}${q.get('to') ? `-${q.get('to')}` : ''}`,
  },
  'stock-status': {
    label: 'Stock Status', docType: 'stockStatus',
    params: { customer: CUSTOMER, details: /^1$/ },
    need: { customer: 'Choose a customer.' },
    name: (q, title) => title || `Stock Status customer ${q.get('customer')}`,
  },
  'item-activity': {
    label: 'Pallet History', docType: 'palletHistory',
    params: { by: /^(pallet|lot|serial|receipt)$/, value: TEXT, customer: CUSTOMER, since: /^\d{4}-\d{2}-\d{2}$/ },
    need: { by: 'Choose what to search by.', value: 'Enter what to search for.' },
    check(q) {
      if (q.get('by') === 'receipt') {
        if (!NUMBER.test(q.get('value'))) throw new Error('A receipt Trans # is numbers only.');
        q.delete('customer'); // the receipt says whose it is
        q.delete('since');
      } else if (!q.has('customer')) {
        throw new Error('Choose a customer.');
      }
    },
    name: (q) => `Pallet History ${q.get('by') === 'receipt' ? 'Receipt ' : ''}${q.get('value')}`,
  },
  'receipt-putaway': {
    label: 'Receipt Putaway', docType: 'receiptPutaway',
    params: { number: NUMBER },
    need: { number: 'Enter a receipt Trans #.' },
    name: (q) => `Receipt Putaway ${q.get('number')}`,
  },
};

const FIELD_NAMES = {
  number: 'Transaction #', customer: 'Customer ID', value: 'search value', since: '“Received since” date',
  from: 'MU label #', to: 'MU label #',
};

// ------------------------------------------------------------------ the key

function hasKey() {
  return fs.existsSync(KEY_FILE());
}

function setKey(value) {
  const key = String(value || '').trim();
  if (!key) throw new Error('The key is empty.');
  if (/\s/.test(key)) throw new Error('The key can’t contain spaces or line breaks.');
  if (key.length < 32) throw new Error('That’s too short for a reports key (the worker needs at least 32 characters).');
  if (!safeStorage.isEncryptionAvailable()) throw new Error('This computer’s keychain isn’t available, so the key can’t be stored safely.');
  fs.mkdirSync(path.dirname(KEY_FILE()), { recursive: true });
  fs.writeFileSync(KEY_FILE(), safeStorage.encryptString(key), { mode: 0o600 });
}

function clearKey() {
  fs.rmSync(KEY_FILE(), { force: true });
}

function readKey() {
  try {
    return safeStorage.decryptString(fs.readFileSync(KEY_FILE()));
  } catch {
    return null;
  }
}

// ------------------------------------------------------------ customers
// The customer picker's list, as Warehouse Manager itself loads it (see
// src/preload/extensiv.js). Kept on disk so the picker works before the WMS
// has loaded. Only ids and names; the page's data is checked, never trusted.

const CUSTOMERS_FILE = () => path.join(app.getPath('userData'), 'customers.json');
let customers = null;

function listCustomers() {
  if (!customers) {
    try { customers = cleanCustomers(JSON.parse(fs.readFileSync(CUSTOMERS_FILE(), 'utf8')).customers); } catch { customers = []; }
  }
  return customers;
}

/** Store a new list from the WMS; returns true if it changed. */
function saveCustomers(given) {
  const list = cleanCustomers(given);
  if (!list.length) return false;
  if (JSON.stringify(list) === JSON.stringify(listCustomers())) return false;
  customers = list;
  fs.mkdirSync(path.dirname(CUSTOMERS_FILE()), { recursive: true });
  fs.writeFileSync(CUSTOMERS_FILE(), JSON.stringify({ updated: new Date().toISOString(), customers: list }, null, 1));
  return true;
}

function cleanCustomers(given) {
  if (!Array.isArray(given)) return [];
  const seen = new Set();
  const out = [];
  for (const c of given.slice(0, 5000)) {
    const id = Number(c?.id);
    const name = String(c?.name ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 120);
    if (!Number.isSafeInteger(id) || id < 1 || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, name });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

// --------------------------------------------------------------- a report

/**
 * Ask the worker for a report and return it as PDF bytes.
 * @returns {Promise<{ pdf: Buffer, fileName: string, docType: string, labels: number|null, allLocated: boolean|null }>}
 */
async function makeReport(baseUrl, given) {
  const report = Object.hasOwn(REPORTS, String(given?.report ?? '')) ? REPORTS[given.report] : null;
  if (!report) throw new Error('Choose a report.');
  const query = new URLSearchParams({ report: given.report });
  for (const [name, shape] of Object.entries(report.params)) {
    const value = String(given?.[name] ?? '').trim();
    if (!value) continue;
    if (!shape.test(value)) throw new Error(`That ${FIELD_NAMES[name] || name} isn’t valid.`);
    query.set(name, value);
  }
  for (const [name, message] of Object.entries(report.need || {})) {
    if (!query.has(name)) throw new Error(message);
  }
  report.check?.(query);

  const key = readKey();
  if (!key) {
    throw new Error(hasKey()
      ? 'The saved reports key can’t be read on this computer. Enter it again in Settings › Quick Reports.'
      : 'Quick Reports isn’t set up yet: add the reports key in Settings › Quick Reports.');
  }

  let res;
  try {
    res = await fetch(`${String(baseUrl).replace(/\/$/, '')}/api/report?${query}`, {
      headers: { Authorization: `Bearer ${key}`, 'X-Dakota-User': `desk:${os.hostname()}` },
      signal: AbortSignal.timeout(110_000),
    });
  } catch (err) {
    throw new Error(err.name === 'TimeoutError' ? 'The report took too long. Try again.' : 'Couldn’t reach the reports worker. Check the connection and try again.');
  }
  if (res.status === 401) throw new Error('The reports worker refused the key. Check it in Settings › Quick Reports.');
  if (!res.ok) {
    let message = `The reports worker answered ${res.status}.`;
    try { message = (await res.json()).error || message; } catch { /* not JSON */ }
    throw new Error(message);
  }
  const html = await res.text();
  const labels = Number(res.headers.get('X-Labels')) || null;
  const located = res.headers.get('X-All-Located'); // Receipt Putaway: '1' or '0'
  const allLocated = located === '1' ? true : located === '0' ? false : null;
  const pdf = await htmlToPdf(html);

  const name = fileSafe(report.name(query, pageTitle(html))) || report.label;
  return { pdf, fileName: `${name}.pdf`, docType: report.docType, labels, allLocated };
}

// The worker's <title> (Stock Status names the customer there).
function pageTitle(html) {
  const m = /<title>([^<]{1,120})<\/title>/i.exec(html);
  if (!m) return '';
  return m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();
}

function fileSafe(name) {
  return String(name).replace(/[\\/:*?"<>|\x00-\x1f]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 100);
}

// Render untrusted HTML to a PDF, sized by the page's own @page rule
// (letter for the summaries, landscape letter for Stock Status and Pallet
// History, 4x6 for MU labels).
let renderSession;
async function htmlToPdf(html) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-report-'));
  const file = path.join(dir, 'report.html');
  fs.writeFileSync(file, html);
  const pageUrl = require('url').pathToFileURL(file).href;

  if (!renderSession) {
    renderSession = session.fromPartition(`quick-reports-${crypto.randomUUID()}`); // in memory, no cookies
    renderSession.webRequest.onBeforeRequest((details, cb) => {
      // The page itself and inline data: images/fonts only.
      const ok = details.url.startsWith('data:') || (details.url.startsWith('file:') && details.resourceType === 'mainFrame');
      cb({ cancel: !ok });
    });
  }

  const win = new BrowserWindow({
    show: false,
    webPreferences: { session: renderSession, javascript: false, sandbox: true, contextIsolation: true, images: true },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  try {
    await win.loadURL(pageUrl);
    return await win.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true });
  } finally {
    win.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { REPORTS, hasKey, setKey, clearKey, makeReport, listCustomers, saveCustomers };
