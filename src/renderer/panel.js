const $ = (id) => document.getElementById(id);
let docs = [];
let settings = null;
let printers = [];
let selectedId = null;

const STATUS_TEXT = { new: 'Not printed', printing: 'Printing…', printed: 'Printed', error: 'Print failed' };

async function init() {
  [docs, settings, printers] = await Promise.all([
    window.desk.listDocs(), window.desk.getSettings(), window.desk.listPrinters(),
  ]);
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
  $('rail').onclick = () => window.desk.togglePanel();
  $('settings').onclick = () => window.desk.openSettings();
  $('print').onclick = () => {
    const value = $('printer').value;
    window.desk.print(selectedId, value === '__auto__' ? undefined : value);
  };
  $('type').onchange = (e) => window.desk.setType(selectedId, e.target.value);
  $('more').onclick = () => window.desk.showFile(selectedId);
}

function render() {
  document.body.classList.toggle('collapsed', !settings.panelOpen);
  const waiting = docs.filter((d) => d.status === 'new' || d.status === 'error').length;
  $('rail-count').hidden = waiting === 0;
  $('rail-count').textContent = waiting;
  $('rail').title = `${waiting ? `${waiting} not printed. ` : ''}Show documents (Ctrl/Cmd+\\)`;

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
    option('__auto__', `Default: ${doc.printer || 'System default'}`, prev === '__auto__'),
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

  const src = `${doc.fileUrl}#view=FitH`;
  if ($('preview').dataset.src !== src) {
    $('preview').src = src;
    $('preview').dataset.src = src;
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
