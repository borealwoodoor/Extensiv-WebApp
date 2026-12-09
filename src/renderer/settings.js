const $ = (id) => document.getElementById(id);
let settings;
let printers = [];
let savedTimer;

async function init() {
  [settings, printers] = await Promise.all([window.desk.getSettings(), window.desk.listPrinters()]);
  render();
  // Keep checkboxes in sync if toggled from the menu while this is open.
  window.desk.onSettingsChanged((s) => {
    settings = s;
    $('darkMode').checked = s.darkMode;
    $('anchorGrids').checked = s.anchorGrids;
    $('debugDocs').checked = s.debugDocs;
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
  for (const key of ['darkMode', 'anchorGrids', 'debugDocs']) {
    $(key).checked = settings[key];
    $(key).onchange = (e) => save({ [key]: e.target.checked });
  }
  $('panelWidth').value = settings.panelWidth;
  $('panelWidth').onchange = (e) => save({ panelWidth: Math.max(280, Math.min(900, Number(e.target.value) || 440)) });
  $('startUrl').value = settings.startUrl;
  $('startUrl').onchange = (e) => { if (/^https?:\/\//.test(e.target.value)) save({ startUrl: e.target.value.trim() }); };
  $('documentHosts').value = settings.documentHosts.join(', ');
  $('documentHosts').onchange = (e) => save({ documentHosts: splitList(e.target.value) });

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
    input.placeholder = key.startsWith('other') ? '(fallback: matches by page size)' : '';
    input.disabled = key.startsWith('other');
    input.onchange = (e) => update({ urlPatterns: splitList(e.target.value) });
    patterns.append(input);

    tr.append(name, media, auto, show, printer, patterns);
    return tr;
  });
  $('types').replaceChildren(...rows);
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
