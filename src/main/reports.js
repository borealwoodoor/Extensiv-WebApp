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

// The reports the worker makes, what they need, and how they file.
const REPORTS = {
  'view-transaction': { label: 'Transaction Summary', docType: 'transactionSummary' },
  'mu-label': { label: 'MU Label', docType: 'muLabel' },
};

// Only these go to the worker, and only in these shapes (the same as the
// Dakota app's /api/extensiv/report).
const PARAMS = {
  report: /^(view-transaction|mu-label)$/,
  number: /^\d{1,12}$/,
  billing: /^0$/,
  from: /^\d{1,20}$/,
  to: /^\d{1,20}$/,
  serials: /^1$/,
  portrait: /^1$/,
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

// --------------------------------------------------------------- a report

/**
 * Ask the worker for a report and return it as PDF bytes.
 * @returns {Promise<{ pdf: Buffer, fileName: string, docType: string, labels: number|null }>}
 */
async function makeReport(baseUrl, given) {
  const query = new URLSearchParams();
  for (const [name, shape] of Object.entries(PARAMS)) {
    const value = String(given?.[name] ?? '').trim();
    if (!value) continue;
    if (!shape.test(value)) throw new Error(`That ${name === 'number' ? 'Transaction #' : name} isn’t valid.`);
    query.set(name, value);
  }
  const report = REPORTS[query.get('report')];
  if (!report) throw new Error('Choose a report.');
  if (query.get('report') === 'view-transaction' && !query.has('number')) throw new Error('Enter a Transaction #.');
  if (query.get('report') === 'mu-label' && !query.has('from')) throw new Error('Enter an MU label #.');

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
  const pdf = await htmlToPdf(html);

  const name = query.get('report') === 'view-transaction'
    ? `Transaction ${query.get('number')}`
    : `MU Label ${query.get('from')}${query.get('to') ? `-${query.get('to')}` : ''}`;
  return { pdf, fileName: `${name}.pdf`, docType: report.docType, labels };
}

// Render untrusted HTML to a PDF, sized by the page's own @page rule
// (letter for the Transaction Summary, 4x6 for MU labels).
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

module.exports = { REPORTS, hasKey, setKey, clearKey, makeReport };
