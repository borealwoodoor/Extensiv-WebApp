const $ = (id) => document.getElementById(id);
let docs = [];
let settings = null;
let printers = [];
let selectedId = null;
let scannerReady = false;
let reportKeySet = false;
let reportDocId = null; // the last report made here, shown in the Quick Reports tab
let reportBusy = false;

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
  $('r-form').onsubmit = async (e) => {
    e.preventDefault();
    if (reportBusy) return;
    const report = $('r-report').value;
    const params = report === 'view-transaction'
      ? { report, number: $('r-number').value.trim(), billing: $('r-nobilling').checked ? '0' : '' }
      : { report, from: $('r-from').value.trim(), to: $('r-to').value.trim(),
          serials: $('r-serials').checked ? '1' : '', portrait: $('r-portrait').checked ? '1' : '' };
    reportBusy = true;
    setReportStatus('Making the report…', 'busy');
    renderReports();
    const out = await window.desk.runReport(params);
    reportBusy = false;
    if (out.error) {
      setReportStatus(out.error, 'error');
    } else {
      reportDocId = out.id;
      setReportStatus(out.labels ? `${out.labels} label${out.labels === 1 ? '' : 's'}. Also in Documents.` : 'Done. Also in Documents.', 'printed');
    }
    renderReports();
  };
  $('r-print').onclick = () => {
    const value = $('r-printer').value;
    window.desk.print(reportDocId, value === '__auto__' ? undefined : value);
  };
}

function setReportStatus(text, kind) {
  $('r-status').textContent = text;
  $('r-status').className = `status ${kind || ''}`;
}

function renderReports() {
  const mu = $('r-report').value === 'mu-label';
  $('r-vt').hidden = mu;
  $('r-mu').hidden = !mu;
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
