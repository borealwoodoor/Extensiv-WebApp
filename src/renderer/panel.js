const $ = (id) => document.getElementById(id);
let docs = [];
let settings = null;
let printers = [];
let selectedId = null;
let scannerReady = false;
let reportKeySet = false;
let reportDocId = null; // the last report made here, shown in the Quick Reports tab
let reportBusy = false;
let customers = []; // [{ id, name }] from Warehouse Manager, sorted by name

const STATUS_TEXT = { new: 'Not printed', printing: 'Printing…', printed: 'Printed', error: 'Print failed' };

async function init() {
  [docs, settings, printers, scannerReady, reportKeySet] = await Promise.all([
    window.desk.listDocs(), window.desk.getSettings(), window.desk.listPrinters(), window.desk.scannerReady(),
    window.desk.reportKeyStatus(),
  ]);
  window.desk.onReportKeyChanged((set) => { reportKeySet = set; render(); });
  initReports();
  window.desk.onScannerReady((ready) => { scannerReady = ready; render(); });
  $('open-wms').onclick = () => window.desk.openWms();
  if (docs.length) selectedId = docs[0].id;
  render();

  window.desk.onDocsUpdated((list) => {
    docs = list;
    if (!docs.some((d) => d.id === selectedId)) selectedId = docs[0]?.id ?? null;
    render();
  });
  window.desk.onDocFocus((id) => { selectedId = id; render(); });
  window.desk.onSettingsChanged((s) => { settings = s; render(); });

  $('close').onclick = () => window.desk.togglePanel();
  $('rail-docs').onclick = () => window.desk.setTab('docs');
  $('rail-scan').onclick = () => window.desk.setTab('scan');
  $('rail-reports').onclick = () => window.desk.setTab('reports');
  $('tab-docs').onclick = () => window.desk.setTab('docs');
  $('tab-scan').onclick = () => window.desk.setTab('scan');
  $('tab-reports').onclick = () => window.desk.setTab('reports');
  $('scan-reload').onclick = () => window.desk.reloadScanner();
  $('settings').onclick = () => window.desk.openSettings();
  $('print').onclick = () => {
    const value = $('printer').value;
    window.desk.print(selectedId, value === '__auto__' ? undefined : value);
  };
  $('type').onchange = (e) => window.desk.setType(selectedId, e.target.value);
  $('more').onclick = () => window.desk.showFile(selectedId);
}

function render() {
  document.documentElement.dataset.theme = settings.darkMode ? 'dark' : 'light';
  document.body.classList.toggle('collapsed', !settings.panelOpen);
  const waiting = docs.filter((d) => d.status === 'new' || d.status === 'error').length;
  for (const id of ['rail-count', 'tab-count']) {
    $(id).hidden = waiting === 0;
    $(id).textContent = waiting;
  }
  $('rail-docs').title = `${waiting ? `${waiting} not printed. ` : ''}Show documents (Ctrl/Cmd+1)`;

  // Tabs. The SmartScan page itself is a separate view the app lays over the
  // area below this header; here we only hide the documents pane.
  const scan = settings.panelTab === 'scan';
  const reportsTab = settings.panelTab === 'reports';
  $('tab-docs').setAttribute('aria-selected', String(!scan && !reportsTab));
  $('tab-scan').setAttribute('aria-selected', String(scan));
  $('tab-reports').setAttribute('aria-selected', String(reportsTab));
  $('docs-pane').hidden = scan || reportsTab;
  $('reports-pane').hidden = !reportsTab;
  renderReports();
  $('scan-wait').hidden = !scan || scannerReady;
  // Kept in the layout (just invisible) on the other tabs, so the tab bar
  // doesn't reflow when you switch tabs.
  $('scan-reload').classList.toggle('invisible', !scan || !scannerReady);

  const list = $('list');
  list.replaceChildren(...docs.map(renderItem));
  $('empty').hidden = docs.length > 0;

  const doc = docs.find((d) => d.id === selectedId);
  $('detail').hidden = !doc;
  if (!doc) return;

  // Type dropdown
  const types = Object.entries(settings.docTypes);
  $('type').replaceChildren(...types.map(([key, t]) => option(key, `${t.label} (${t.media === 'label4x6' ? '4×6' : 'Letter'})`, key === doc.type)));

  // Printer dropdown, keeping a manual choice while the same doc stays selected
  const prev = $('printer').dataset.docId === doc.id ? $('printer').value : '__auto__';
  $('printer').replaceChildren(
    option('__auto__', `${doc.printer || 'System default'} (default)`, prev === '__auto__'),
    ...printers.map((p) => option(p.name, p.displayName, prev === p.name)),
  );
  $('printer').dataset.docId = doc.id;

  $('print').disabled = doc.status === 'printing';
  $('print').textContent = doc.status === 'printed' ? 'Print again' : 'Print';

  const status = $('status');
  status.className = `status ${doc.status}`;
  status.textContent = doc.status === 'printed' ? `Printed to ${doc.printedTo}`
    : doc.status === 'error' ? `Print failed: ${doc.error}`
    : STATUS_TEXT[doc.status];

  // Display only: hide Chromium's PDF toolbar (the panel has its own Print).
  const src = `${doc.fileUrl}#toolbar=0&navpanes=0&view=Fit`;
  if ($('preview').dataset.src !== src) {
    $('preview').src = src;
    $('preview').dataset.src = src;
  }
}

// ------------------------------------------------------------ Quick Reports

function initReports() {
  $('r-open-settings').onclick = () => window.desk.openSettings();
  $('r-report').onchange = () => renderReports();
  $('r-by').onchange = () => renderReports();
  let saved = '';
  try { saved = localStorage.getItem('reports.customer') || ''; } catch { /* no storage */ }
  $('r-customer').value = saved;
  window.desk.reportCustomers().then((list) => setCustomers(list, saved));
  window.desk.onReportCustomers((list) => setCustomers(list, customerValue()));
  $('r-form').onsubmit = async (e) => {
    e.preventDefault();
    if (reportBusy) return;
    const params = reportParams($('r-report').value);
    if (params.customer) {
      try { localStorage.setItem('reports.customer', params.customer); } catch { /* no storage */ }
    }
    reportBusy = true;
    setReportStatus('Making the report…', 'busy');
    renderReports();
    const out = await window.desk.runReport(params);
    reportBusy = false;
    if (out.error) {
      setReportStatus(out.error, 'error');
    } else {
      reportDocId = out.id;
      const lead = out.labels ? `${out.labels} label${out.labels === 1 ? '' : 's'}.`
        : out.allLocated === true ? 'Every pallet is located.'
        : out.allLocated === false ? 'Some pallets aren’t located.'
        : 'Done.';
      setReportStatus(`${lead} Also in Documents.`, out.allLocated === false ? 'error' : 'printed');
    }
    renderReports();
  };
  $('r-print').onclick = () => {
    const value = $('r-printer').value;
    window.desk.print(reportDocId, value === '__auto__' ? undefined : value);
  };
}

// The customer list from Warehouse Manager makes the Customer field a
// dropdown; until there is one, it's a box for the Customer ID.
function setCustomers(list, keep) {
  customers = Array.isArray(list) ? list : [];
  const sel = $('r-customer-list');
  const known = customers.some((c) => String(c.id) === String(keep));
  sel.replaceChildren(
    option('', 'Choose a customer…', !known),
    ...customers.map((c) => option(String(c.id), c.name, String(c.id) === String(keep))),
  );
  sel.hidden = !customers.length;
  $('r-customer').hidden = customers.length > 0;
  if (!customers.length) $('r-customer').value = keep || '';
}

function customerValue() {
  return customers.length ? $('r-customer-list').value : $('r-customer').value.trim();
}

// What each report sends (main checks the shapes again before the worker).
function reportParams(report) {
  const v = (id) => (id === 'r-customer' ? customerValue() : $(id).value.trim());
  const on = (id, value) => ($(id).checked ? value : '');
  switch (report) {
    case 'view-transaction': return { report, number: v('r-number'), billing: on('r-nobilling', '0') };
    case 'mu-label': return { report, from: v('r-from'), to: v('r-to'), serials: on('r-serials', '1'), portrait: on('r-portrait', '1') };
    case 'stock-status': return { report, customer: v('r-customer'), details: on('r-details', '1') };
    case 'item-activity': {
      const by = $('r-by').value;
      return by === 'receipt'
        ? { report, by, value: v('r-value') }
        : { report, by, value: v('r-value'), customer: v('r-customer'), since: v('r-since') };
    }
    case 'receipt-putaway': return { report, number: v('r-receipt') };
    default: return { report };
  }
}

const SEARCH_BY = { pallet: 'Pallet ID', lot: 'Lot #', serial: 'Serial #', receipt: 'Receipt Trans #' };

function setReportStatus(text, kind) {
  $('r-status').textContent = text;
  $('r-status').className = `status ${kind || ''}`;
}

function renderReports() {
  const report = $('r-report').value;
  const byReceipt = $('r-by').value === 'receipt';
  $('r-vt').hidden = report !== 'view-transaction';
  $('r-mu').hidden = report !== 'mu-label';
  $('r-ss').hidden = report !== 'stock-status';
  $('r-ia').hidden = report !== 'item-activity';
  $('r-rp').hidden = report !== 'receipt-putaway';
  $('r-cust').hidden = !(report === 'stock-status' || (report === 'item-activity' && !byReceipt));
  $('r-since-field').hidden = report !== 'item-activity';
  $('r-value-label').textContent = SEARCH_BY[$('r-by').value];
  $('r-value').inputMode = byReceipt ? 'numeric' : 'text';
  $('r-setup').hidden = reportKeySet;
  $('r-form').hidden = !reportKeySet;
  $('r-run').disabled = reportBusy;
  $('r-run').textContent = reportBusy ? 'Generating…' : 'Generate';

  const doc = reportKeySet && docs.find((d) => d.id === reportDocId);
  $('r-result').hidden = !doc;
  if (!doc) return;
  const prev = $('r-printer').dataset.docId === doc.id ? $('r-printer').value : '__auto__';
  $('r-printer').replaceChildren(
    option('__auto__', `${doc.printer || 'System default'} (default)`, prev === '__auto__'),
    ...printers.map((p) => option(p.name, p.displayName, prev === p.name)),
  );
  $('r-printer').dataset.docId = doc.id;
  $('r-print').disabled = doc.status === 'printing';
  $('r-print').textContent = doc.status === 'printed' ? 'Print again' : 'Print';
  const status = $('r-print-status');
  status.className = `status ${doc.status}`;
  status.textContent = doc.status === 'printed' ? `${doc.typeLabel} printed to ${doc.printedTo}`
    : doc.status === 'error' ? `Print failed: ${doc.error}`
    : `${doc.typeLabel}: ${STATUS_TEXT[doc.status]}`;
  const src = `${doc.fileUrl}#toolbar=0&navpanes=0&view=Fit`;
  if ($('r-preview').dataset.src !== src) {
    $('r-preview').src = src;
    $('r-preview').dataset.src = src;
  }
}

function renderItem(doc) {
  const li = document.createElement('li');
  li.className = `doc ${doc.id === selectedId ? 'selected' : ''}`;
  li.tabIndex = 0;
  li.onclick = () => { selectedId = doc.id; render(); };
  li.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') li.onclick(); };

  const badge = document.createElement('span');
  badge.className = `badge ${doc.media}`;
  badge.textContent = doc.media === 'label4x6' ? '4×6' : 'LTR';

  const main = document.createElement('div');
  main.className = 'doc-main';
  const title = document.createElement('div');
  title.className = 'doc-title';
  title.textContent = doc.typeLabel;
  const sub = document.createElement('div');
  sub.className = 'doc-sub';
  sub.textContent = `${new Date(doc.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · ${doc.fileName || ''}`;
  main.append(title, sub);

  const status = document.createElement('span');
  status.className = `pill ${doc.status}`;
  status.textContent = STATUS_TEXT[doc.status];

  const remove = document.createElement('button');
  remove.className = 'icon small';
  remove.title = 'Remove from list';
  remove.textContent = '✕';
  remove.onclick = (e) => { e.stopPropagation(); window.desk.removeDoc(doc.id); };

  li.append(badge, main, status, remove);
  return li;
}

function option(value, label, selected) {
  const o = document.createElement('option');
  o.value = value;
  o.textContent = label;
  o.selected = !!selected;
  return o;
}

init();
