const $ = (id) => document.getElementById(id);
let settings;
let printers = [];
let savedTimer;
// Document types made from the Quick Reports tab (never matched by URL).
const REPORT_TYPES = ['transactionSummary', 'muLabel', 'stockStatus', 'palletHistory', 'receiptPutaway'];

async function init() {
  [settings, printers] = await Promise.all([window.desk.getSettings(), window.desk.listPrinters()]);
  render();
  // Keep checkboxes in sync if toggled from the menu while this is open.
  window.desk.onSettingsChanged((s) => {
    settings = s;
    $('darkMode').checked = s.darkMode;
    document.documentElement.dataset.theme = s.darkMode ? 'dark' : 'light';
    $('anchorGrids').checked = s.anchorGrids;
    $('debugDocs').checked = s.debugDocs;
    $('zoom').value = String(s.zoom);
  });
}

async function save(partial) {
  settings = await window.desk.patchSettings(partial);
  $('saved').classList.add('show');
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => $('saved').classList.remove('show'), 1200);
}

function printerSelect(value, emptyLabel) {
  const sel = document.createElement('select');
  sel.append(option('', emptyLabel, !value));
  for (const p of printers) sel.append(option(p.name, p.displayName + (p.isDefault ? ' (system default)' : ''), p.name === value));
  // A saved printer that isn't connected right now stays selectable.
  if (value && !printers.some((p) => p.name === value)) sel.append(option(value, `${value} (not found)`, true));
  return sel;
}

function render() {
  document.documentElement.dataset.theme = settings.darkMode ? 'dark' : 'light';
  for (const key of ['darkMode', 'anchorGrids', 'debugDocs']) {
    $(key).checked = settings[key];
    $(key).onchange = (e) => save({ [key]: e.target.checked });
  }
  const ZOOMS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
  $('zoom').replaceChildren(...ZOOMS.map((z) => option(String(z), `${z}%`, z === settings.zoom)));
  $('zoom').onchange = (e) => save({ zoom: Number(e.target.value) });

  $('hardwareAcceleration').checked = settings.hardwareAcceleration;
  $('hardwareAcceleration').onchange = async (e) => { await save({ hardwareAcceleration: e.target.checked }); renderGpu(); };
  $('relaunch').onclick = () => window.desk.relaunch();
  renderGpu();

  $('panelWidth').value = settings.panelWidth;
  $('panelWidth').onchange = (e) => save({ panelWidth: Math.max(280, Math.min(900, Number(e.target.value) || 440)) });
  $('startUrl').value = settings.startUrl;
  $('startUrl').onchange = (e) => { if (/^https?:\/\//.test(e.target.value)) save({ startUrl: e.target.value.trim() }); };
  $('scannerUrl').value = settings.scannerUrl;
  $('scannerUrl').onchange = (e) => { if (/^https?:\/\//.test(e.target.value)) save({ scannerUrl: e.target.value.trim() }); };

  $('reportsUrl').value = settings.reportsUrl;
  $('reportsUrl').onchange = async (e) => {
    await save({ reportsUrl: e.target.value.trim() });
    e.target.value = settings.reportsUrl; // refused unless https (or a local worker)
  };
  $('reportKeySave').onclick = async () => {
    const out = await window.desk.setReportKey($('reportKey').value);
    $('reportKey').value = '';
    renderReportKey(out.error);
  };
  $('reportKeyClear').onclick = async () => { await window.desk.clearReportKey(); renderReportKey(); };
  renderReportKey();

  for (const key of ['letterPrinter', 'labelPrinter']) {
    const sel = printerSelect(settings[key], 'System default');
    sel.id = key;
    sel.onchange = (e) => save({ [key]: e.target.value });
    $(key).replaceWith(sel);
  }

  const rows = Object.entries(settings.docTypes).map(([key, t]) => {
    const tr = document.createElement('tr');
    const update = (patch) => {
      const docTypes = structuredClone(settings.docTypes);
      Object.assign(docTypes[key], patch);
      save({ docTypes });
    };

    const name = cell(t.label);
    const media = document.createElement('td');
    const mediaSel = document.createElement('select');
    mediaSel.append(option('letter', 'Letter', t.media === 'letter'), option('label4x6', '4×6 label', t.media === 'label4x6'));
    mediaSel.onchange = (e) => update({ media: e.target.value });
    media.append(mediaSel);

    const auto = checkboxCell(t.autoPrint, (v) => update({ autoPrint: v }), `Auto-print ${t.label}`);
    const show = checkboxCell(t.showInPanel, (v) => update({ showInPanel: v }), `Show ${t.label} in panel`);

    const printer = document.createElement('td');
    const pSel = printerSelect(t.printer, t.media === 'label4x6' ? 'Label default' : 'Letter default');
    pSel.onchange = (e) => update({ printer: e.target.value });
    printer.append(pSel);

    const patterns = document.createElement('td');
    const input = document.createElement('input');
    input.type = 'text';
    input.value = (t.urlPatterns || []).join(', ');
    const fromReports = REPORT_TYPES.includes(key);
    const fixed = key.startsWith('other') || key === 'attachment' || fromReports;
    input.placeholder = key === 'attachment' ? '(PDFs you download)' : fromReports ? '(Quick Reports)' : fixed ? '(fallback: matches by page size)' : '';
    input.disabled = fixed;
    input.onchange = (e) => update({ urlPatterns: splitList(e.target.value) });
    patterns.append(input);

    tr.append(name, media, auto, show, printer, patterns);
    return tr;
  });
  $('types').replaceChildren(...rows);
}

async function renderReportKey(error) {
  const set = await window.desk.reportKeyStatus();
  $('reportKeyClear').hidden = !set;
  $('reportKey').placeholder = set ? '•••••••• (saved; type to replace)' : 'Paste the key';
  $('reportKeyStatus').textContent = error || (set ? 'Saved' : 'Not set');
  $('reportKeyStatus').style.color = error ? 'var(--err)' : set ? 'var(--ok)' : '';
}

async function renderGpu() {
  const { enabled, active } = await window.desk.gpuStatus();
  const pending = enabled !== active;
  $('gpu-status').textContent = pending
    ? `Takes effect after a restart (currently ${active ? 'on' : 'off'}).`
    : `Currently ${active ? 'on: the GPU draws the app' : 'off: software rendering'}.`;
  $('relaunch').hidden = !pending;
}

function cell(text) {
  const td = document.createElement('td');
  td.textContent = text;
  return td;
}

function checkboxCell(checked, onChange, label) {
  const td = document.createElement('td');
  td.className = 'center';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = checked;
  cb.setAttribute('aria-label', label);
  cb.onchange = (e) => onChange(e.target.checked);
  td.append(cb);
  return td;
}

function option(value, label, selected) {
  const o = document.createElement('option');
  o.value = value;
  o.textContent = label;
  o.selected = !!selected;
  return o;
}

function splitList(s) {
  return s.split(',').map((x) => x.trim()).filter(Boolean);
}

init();
