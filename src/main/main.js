const {
  app, BaseWindow, BrowserWindow, WebContentsView, Menu, ipcMain, session, shell, dialog, webFrameMain,
} = require('electron');
const fs = require('fs');
const path = require('path');
const { Settings } = require('./settings');
const { DocumentManager } = require('./documents');
const reports = require('./reports');

const ROOT = path.join(__dirname, '..');
const PARTITION = 'persist:extensiv';
// Frames on these hosts get the dense/dark CSS and userscripts.
const EXTENSIV_HOSTS = ['extensiv.com', 'secure-wms.com', 'secure.wms.com', '3plcentral.com'];

const args = process.argv.slice(1);
const argUrl = args.find((a) => a.startsWith('--url='))?.slice(6);
const argDebugDocs = args.includes('--debug-docs');

const APP_NAME = 'DW Extensiv Integration';

// The app was called "Extensiv Desk" first. Move its data folder (login,
// settings, documents) to the new name so nothing is lost.
if (!process.env.EXTDESK_USER_DATA) {
  const oldDir = path.join(app.getPath('appData'), 'Extensiv Desk');
  const newDir = app.getPath('userData');
  // Electron may already have created an empty newDir by now, so "not yet
  // used" means no settings.json there (it's written on first close).
  const newUnused = !fs.existsSync(path.join(newDir, 'settings.json'));
  if (oldDir !== newDir && fs.existsSync(oldDir) && newUnused) {
    try {
      fs.rmSync(newDir, { recursive: true, force: true });
      fs.renameSync(oldDir, newDir);
    } catch (err) {
      console.error('Could not move old data folder:', err);
    }
  }
}

// Separate profile for testing (keeps the real login and settings untouched).
if (process.env.EXTDESK_USER_DATA) {
  app.setPath('userData', process.env.EXTDESK_USER_DATA);
  app.setPath('downloads', path.join(process.env.EXTDESK_USER_DATA, 'downloads'));
}

// Hardware acceleration can only be turned off before the app is ready, so
// read that one setting straight from the file.
try {
  const saved = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'settings.json'), 'utf8'));
  if (saved.hardwareAcceleration === false) app.disableHardwareAcceleration();
} catch { /* first run: keep it on */ }

// `electron . --set-report-key < file`: store the Quick Reports key from
// stdin (keychain-encrypted, as Settings does) and exit, so it can be copied
// from another project's env without anyone seeing it.
if (args.includes('--set-report-key')) {
  const chunks = [];
  process.stdin.on('data', (c) => chunks.push(c));
  process.stdin.on('end', () => app.whenReady().then(() => {
    try {
      reports.setKey(Buffer.concat(chunks).toString('utf8'));
      console.log('Quick Reports key saved.');
      app.exit(0);
    } catch (err) {
      console.error(`Quick Reports key not saved: ${err.message}`);
      app.exit(1);
    }
  }));
} else if (!app.requestSingleInstanceLock()) app.quit();

let settings;
let docs;
let win; // BaseWindow
let extensivView;
let panelView;
let scannerView; // SmartScan, created the first time its tab is opened
// SmartScan signs in with the 3PL Warehouse Manager session, which exists
// only once the WMS (3w.extensiv.com) has loaded in the main view. Opened
// before that, it fails with "HttpStatus: 404", so it waits for this.
let wmsReady = false;
const WMS_HOST = '3w.extensiv.com';
const WMS_ENTRY_URL = 'https://app.extensiv.com/3pl-warehouse-manager';
let settingsWin;

// Read on every page load, so CSS edits apply on reload (Cmd/Ctrl+R).
// Injected pages are https, so they can't load our files directly: an
// `url("img/x.png")` in an inject stylesheet is inlined as a data: URL.
const readInjectCss = (name) => fs.readFileSync(path.join(ROOT, 'inject', name), 'utf8')
  .replace(/url\(["']?(img\/[\w.-]+\.png)["']?\)/g, (_, rel) =>
    `url("data:image/png;base64,${fs.readFileSync(path.join(ROOT, 'inject', rel)).toString('base64')}")`);

// ------------------------------------------------------------------ startup

app.whenReady().then(() => {
  if (args.includes('--set-report-key')) return;
  settings = new Settings();
  if (argDebugDocs) settings.data.debugDocs = true; // this run only

  const ses = session.fromPartition(PARTITION);
  // Present as plain Chrome so the site doesn't treat the app differently.
  ses.setUserAgent(ses.getUserAgent().replace(/\s(Electron|extensiv-webapp|Extensiv Desk|DW Extensiv Integration)\/\S+/g, ''));

  docs = new DocumentManager(settings, ses);
  ensureUserscriptsFolder();
  createMainWindow(ses);
  buildMenu();

  docs.on('updated', () => sendToPanels('docs:updated', docs.list()));
  docs.on('focus', (id) => {
    // Don't pull someone off SmartScan mid-scan; the Documents tab shows a
    // count instead.
    if (!settings.get('panelOpen')) {
      settings.set('panelTab', 'docs');
      setPanelOpen(true);
    }
    sendToPanels('docs:focus', id);
  });

  settings.on('change', (key, value) => {
    if (key === 'zoom') applyZoom();
    if (key === 'darkMode') {
      broadcastToFrames('extdesk:dark-mode', value);
      applyScannerDark();
    }
    if (key === 'anchorGrids') broadcastToFrames('extdesk:anchor-grids', value);
    if (key === 'docTypes' || key === 'letterPrinter' || key === 'labelPrinter') {
      sendToPanels('docs:updated', docs.list());
    }
    if (['darkMode', 'anchorGrids', 'debugDocs', 'panelOpen', 'panelTab', 'zoom'].includes(key)) buildMenu();
    sendToPanels('settings:changed', settings.get());
  });
});

app.on('second-instance', () => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});

app.on('window-all-closed', () => app.quit());

// --------------------------------------------------------------- main window

function createMainWindow(ses) {
  const bounds = settings.get('windowBounds');
  win = new BaseWindow({
    ...bounds,
    minWidth: 900,
    minHeight: 600,
    title: APP_NAME,
    backgroundColor: '#1e1e1e',
  });

  extensivView = new WebContentsView({ webPreferences: extensivPrefs(ses) });
  panelView = new WebContentsView({
    webPreferences: {
      preload: path.join(ROOT, 'preload', 'panel.js'),
      sandbox: true,
      contextIsolation: true,
      plugins: true, // Chromium's PDF viewer for the preview
    },
  });

  win.contentView.addChildView(extensivView);
  win.contentView.addChildView(panelView);
  layout();
  win.on('resize', onWindowResize);
  win.on('close', () => settings.set('windowBounds', win.getNormalBounds()));
  win.on('closed', () => { win = null; });

  docs.attach(extensivView.webContents, openInAppWindow);
  extensivView.webContents.on('did-frame-finish-load', (_e, _isMain, processId, routingId) => {
    if (wmsReady) return;
    let host = '';
    try { host = new URL(webFrameMain.fromId(processId, routingId)?.url || '').hostname; } catch { /* ignore */ }
    if (host !== WMS_HOST) return;
    wmsReady = true;
    sendToPanels('scanner:ready', true);
    layout();
  });
  // Chromium keeps zoom per site and resets it when the page moves to another
  // site (app.extensiv.com -> login...), so re-apply after each navigation.
  extensivView.webContents.on('did-navigate', applyZoom);
  extensivView.webContents.on('page-title-updated', (_e, title) => win?.setTitle(`${title} - ${APP_NAME}`));
  guardNavigation(extensivView.webContents);

  panelView.webContents.loadFile(path.join(ROOT, 'renderer', 'panel.html'));
  extensivView.webContents.loadURL(argUrl || settings.get('startUrl'));
}

const ZOOM_STEPS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];

function applyZoom() {
  if (extensivView) extensivView.webContents.setZoomFactor(settings.get('zoom') / 100);
}

function stepZoom(dir) {
  const z = settings.get('zoom');
  const next = dir === 0 ? 100
    : dir > 0 ? (ZOOM_STEPS.find((s) => s > z) ?? z)
    : ([...ZOOM_STEPS].reverse().find((s) => s < z) ?? z);
  settings.set('zoom', next);
}

function extensivPrefs(ses) {
  return {
    session: ses,
    preload: path.join(ROOT, 'preload', 'extensiv.js'),
    nodeIntegrationInSubFrames: true, // run the preload in the WMS iframe too
    sandbox: true,
    contextIsolation: true,
  };
}

// Width of the collapsed strip on the right edge.
const RAIL_WIDTH = 34;
// Height of the panel's header (tabs); SmartScan sits below it. Must match
// .bar in app.css.
const PANEL_HEADER = 44;

// Extensiv re-lays out its grids on every size change, which made dragging
// the window edge choppy. While the window is being resized, only the side
// panel follows it; the Extensiv view keeps its old size (clipped, or with a
// dark gap) and snaps to the new size once resizing has paused.
const RESIZE_SETTLE_MS = 150;
let resizeTimer = null;
function onWindowResize() {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { resizeTimer = null; layout(); }, RESIZE_SETTLE_MS);
  layout({ holdMain: true });
}

function layout({ holdMain = false } = {}) {
  if (!win) return;
  const { width, height } = win.getContentBounds();
  const open = settings.get('panelOpen');
  const panelWidth = open ? Math.min(settings.get('panelWidth'), Math.floor(width * 0.6)) : RAIL_WIDTH;
  const x = width - panelWidth;
  if (!holdMain) extensivView.setBounds({ x: 0, y: 0, width: x, height });
  panelView.setBounds({ x, y: 0, width: panelWidth, height });

  const showScanner = open && settings.get('panelTab') === 'scan' && wmsReady;
  if (showScanner) ensureScanner();
  if (scannerView) {
    scannerView.setBounds({ x, y: PANEL_HEADER, width: panelWidth, height: Math.max(0, height - PANEL_HEADER) });
    // Hidden, not destroyed, so switching tabs never loses a scan in progress.
    scannerView.setVisible(showScanner);
  }
}

function setPanelOpen(open) {
  settings.set('panelOpen', open);
  layout();
}

const PANEL_TABS = ['docs', 'scan', 'reports'];
function setPanelTab(tab) {
  settings.set('panelTab', PANEL_TABS.includes(tab) ? tab : 'docs');
  if (!settings.get('panelOpen')) settings.set('panelOpen', true);
  layout();
}

// SmartScan (Extensiv's scanner web app), shown in the side panel with the
// same login. Plain view: none of the WMS CSS/userscripts apply to it.
// Anything it prints goes through document capture like the main view.
let scannerDarkKey = null;
async function applyScannerDark() {
  if (!scannerView) return;
  const wc = scannerView.webContents;
  const want = settings.get('darkMode');
  if (want && !scannerDarkKey) {
    scannerDarkKey = 'pending';
    scannerDarkKey = await wc.insertCSS(readInjectCss('smartscan-dark.css'), { cssOrigin: 'author' });
  } else if (!want && scannerDarkKey && scannerDarkKey !== 'pending') {
    const key = scannerDarkKey;
    scannerDarkKey = null;
    await wc.removeInsertedCSS(key);
  }
}

function ensureScanner() {
  if (scannerView) return;
  scannerView = new WebContentsView({
    webPreferences: { session: session.fromPartition(PARTITION), sandbox: true, contextIsolation: true },
  });
  win.contentView.addChildView(scannerView);
  docs.attach(scannerView.webContents, openInAppWindow);
  guardNavigation(scannerView.webContents);
  scannerView.webContents.on('dom-ready', () => {
    scannerView.webContents.insertCSS(readInjectCss('smartscan.css'), { cssOrigin: 'author' });
    scannerDarkKey = null; // inserted CSS is gone after a reload
    applyScannerDark();
  });
  scannerView.webContents.loadURL(settings.get('scannerUrl'));
}

// New tabs that are not documents (other Extensiv screens, help pages...)
// open as in-app windows sharing the same login, never in the browser.
function openInAppWindow(url) {
  const child = new BrowserWindow({
    width: 1200,
    height: 850,
    title: APP_NAME,
    webPreferences: extensivPrefs(session.fromPartition(PARTITION)),
  });
  docs.attach(child.webContents, openInAppWindow);
  guardNavigation(child.webContents);
  child.loadURL(url);
}

function guardNavigation(contents) {
  // Only http(s) inside the app; mailto: etc. go to the OS.
  contents.on('will-navigate', (e, url) => {
    if (!/^https?:/i.test(url)) { e.preventDefault(); shell.openExternal(url); }
  });
}

// ------------------------------------------------------------ frames & IPC

function isExtensivUrl(url) {
  try {
    const { hostname } = new URL(url);
    const hosts = [...EXTENSIV_HOSTS, new URL(argUrl || settings.get('startUrl')).hostname];
    return hosts.some((h) => hostname === h || hostname.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

ipcMain.on('extdesk:frame-init', (event, url) => {
  if (!isExtensivUrl(url)) { event.returnValue = { isExtensiv: false }; return; }
  event.returnValue = {
    isExtensiv: true,
    denseCss: readInjectCss('dense.css'),
    darkCss: readInjectCss('dark.css'),
    darkMode: settings.get('darkMode'),
    anchorGrids: settings.get('anchorGrids'),
    userscripts: loadUserscripts(url),
  };
});

function allExtensivContents() {
  const list = [];
  if (extensivView) list.push(extensivView.webContents);
  for (const w of BrowserWindow.getAllWindows()) {
    if (w !== settingsWin && !w.isDestroyed()) list.push(w.webContents);
  }
  return list;
}

function broadcastToFrames(channel, value) {
  for (const wc of allExtensivContents()) {
    if (wc.isDestroyed()) continue;
    for (const frame of wc.mainFrame.framesInSubtree) {
      try { frame.send(channel, value); } catch { /* frame gone */ }
    }
  }
}

function sendToPanels(channel, payload) {
  for (const wc of [panelView?.webContents, settingsWin?.webContents]) {
    if (wc && !wc.isDestroyed()) wc.send(channel, payload);
  }
}

ipcMain.handle('docs:list', () => docs.list());
ipcMain.handle('docs:print', (_e, id, printer) => docs.print(id, printer));
ipcMain.handle('docs:set-type', (_e, id, type) => docs.setType(id, type));
ipcMain.handle('docs:remove', (_e, id) => docs.remove(id));
ipcMain.handle('docs:show-file', (_e, id) => { const d = docs.get(id); if (d) shell.showItemInFolder(d.savedPath && fs.existsSync(d.savedPath) ? d.savedPath : d.filePath); });
ipcMain.handle('printers:list', async () => {
  const printers = await extensivView.webContents.getPrintersAsync();
  return printers.map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!p.isDefault }));
});
ipcMain.handle('settings:get', () => settings.get());
ipcMain.handle('settings:patch', (_e, partial) => {
  if ('reportsUrl' in partial && !/^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(String(partial.reportsUrl))) {
    delete partial.reportsUrl; // https only (plain http just for a local worker): the key goes with every request
  }
  const allowed = ['startUrl', 'scannerUrl', 'reportsUrl', 'letterPrinter', 'labelPrinter', 'darkMode', 'anchorGrids',
    'panelWidth', 'debugDocs', 'docTypes', 'zoom', 'hardwareAcceleration'];
  const clean = Object.fromEntries(Object.entries(partial).filter(([k]) => allowed.includes(k)));
  settings.patch(clean);
  if ('panelWidth' in clean) layout();
  return settings.get();
});
ipcMain.handle('app:relaunch', () => { app.relaunch(); app.exit(0); });
ipcMain.handle('app:gpu', () => ({
  enabled: settings.get('hardwareAcceleration'),
  active: app.getGPUFeatureStatus().gpu_compositing?.startsWith('enabled') ?? false,
}));
ipcMain.handle('panel:toggle', () => setPanelOpen(!settings.get('panelOpen')));
ipcMain.handle('panel:tab', (_e, tab) => setPanelTab(tab));
ipcMain.handle('scanner:ready', () => wmsReady);
ipcMain.handle('wms:open', () => extensivView.webContents.loadURL(WMS_ENTRY_URL));
ipcMain.handle('scanner:reload', () => {
  if (!scannerView) return;
  scannerView.webContents.loadURL(settings.get('scannerUrl'));
});
ipcMain.handle('settings:open', () => openSettings());

// Quick Reports. The key can be set or cleared, only from the Settings
// window, and never read back by any page.
ipcMain.handle('reports:key-status', () => reports.hasKey());
ipcMain.handle('reports:set-key', (e, value) => {
  if (e.sender !== settingsWin?.webContents) return { error: 'Not allowed.' };
  try { reports.setKey(value); } catch (err) { return { error: err.message }; }
  sendToPanels('reports:key-changed', true);
  return { ok: true };
});
ipcMain.handle('reports:clear-key', (e) => {
  if (e.sender !== settingsWin?.webContents) return { error: 'Not allowed.' };
  reports.clearKey();
  sendToPanels('reports:key-changed', false);
  return { ok: true };
});
ipcMain.handle('reports:customers', () => reports.listCustomers());
// From the Warehouse Manager frame (src/preload/extensiv.js), and only from it.
ipcMain.on('extdesk:customers', (event, list) => {
  let url;
  try { url = new URL(event.senderFrame?.url || ''); } catch { return; }
  if (!isExtensivUrl(url.href) || !url.pathname.toLowerCase().startsWith('/smartui')) return;
  try {
    if (reports.saveCustomers(list)) sendToPanels('reports:customers', reports.listCustomers());
  } catch (err) {
    console.error('Could not save the customer list:', err);
  }
});
ipcMain.handle('reports:run', async (_e, params) => {
  try {
    const made = await reports.makeReport(settings.get('reportsUrl'), params);
    const doc = await docs.addPdf(made.pdf, {
      url: `report:${params.report}`, fileName: made.fileName, forceType: made.docType,
    });
    return { id: doc.id, labels: made.labels, allLocated: made.allLocated };
  } catch (err) {
    return { error: err.message || String(err) };
  }
});

// ------------------------------------------------------------ userscripts

function userscriptsDir() {
  return path.join(app.getPath('userData'), 'userscripts');
}

function ensureUserscriptsFolder() {
  const dir = userscriptsDir();
  if (fs.existsSync(dir)) return;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'example.js.disabled'), [
    '// Rename to example.js to enable. Runs in the page, after DOMContentLoaded.',
    '// @match lines limit which frames it runs in (* is a wildcard).',
    '// With no @match it runs in every Extensiv frame.',
    '// @match https://*.extensiv.com/smartui*',
    '',
    "console.log('Hello from a userscript in', location.href);",
    '',
  ].join('\n'));
}

function loadUserscripts(url) {
  const dir = userscriptsDir();
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort(); } catch { return []; }
  const out = [];
  for (const name of files) {
    const code = fs.readFileSync(path.join(dir, name), 'utf8');
    const matches = [...code.matchAll(/^\s*\/\/\s*@match\s+(\S+)/gm)].map((m) => m[1]);
    if (matches.length && !matches.some((g) => globToRegex(g).test(url))) continue;
    out.push({ name, code });
  }
  return out;
}

function globToRegex(glob) {
  return new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');
}

// ------------------------------------------------------------ settings & menu

function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.focus(); return; }
  settingsWin = new BrowserWindow({
    width: 860,
    height: 760,
    title: 'Settings',
    webPreferences: {
      preload: path.join(ROOT, 'preload', 'panel.js'),
      sandbox: true,
      contextIsolation: true,
    },
  });
  settingsWin.removeMenu?.();
  settingsWin.loadFile(path.join(ROOT, 'renderer', 'settings.html'));
  settingsWin.on('closed', () => { settingsWin = null; });
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const wc = () => extensivView.webContents;
  const template = [
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'Cmd+,', click: openSettings },
        { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    }] : []),
    {
      label: 'File',
      submenu: [
        ...(isMac ? [] : [{ label: 'Settings…', accelerator: 'Ctrl+,', click: openSettings }, { type: 'separator' }]),
        { label: 'Home', accelerator: 'CmdOrCtrl+Shift+H', click: () => wc().loadURL(argUrl || settings.get('startUrl')) },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Back', accelerator: isMac ? 'Cmd+[' : 'Alt+Left', click: () => wc().navigationHistory.canGoBack() && wc().navigationHistory.goBack() },
        { label: 'Forward', accelerator: isMac ? 'Cmd+]' : 'Alt+Right', click: () => wc().navigationHistory.canGoForward() && wc().navigationHistory.goForward() },
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => wc().reload() },
        { type: 'separator' },
        { label: 'Side Panel', type: 'checkbox', checked: settings.get('panelOpen'), accelerator: 'CmdOrCtrl+\\', click: () => setPanelOpen(!settings.get('panelOpen')) },
        { label: 'Documents', type: 'radio', checked: !['scan', 'reports'].includes(settings.get('panelTab')), accelerator: 'CmdOrCtrl+1', click: () => setPanelTab('docs') },
        { label: 'SmartScan', type: 'radio', checked: settings.get('panelTab') === 'scan', accelerator: 'CmdOrCtrl+2', click: () => setPanelTab('scan') },
        { label: 'Quick Reports', type: 'radio', checked: settings.get('panelTab') === 'reports', accelerator: 'CmdOrCtrl+3', click: () => setPanelTab('reports') },
        { label: 'Dark Mode', type: 'checkbox', checked: settings.get('darkMode'), accelerator: 'CmdOrCtrl+Shift+D', click: (item) => settings.set('darkMode', item.checked) },
        { label: 'Anchor Grids to Window Bottom', type: 'checkbox', checked: settings.get('anchorGrids'), click: (item) => settings.set('anchorGrids', item.checked) },
        { type: 'separator' },
        { label: `Actual Size${settings.get('zoom') !== 100 ? ` (now ${settings.get('zoom')}%)` : ''}`, accelerator: 'CmdOrCtrl+0', click: () => stepZoom(0) },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: () => stepZoom(1) },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => stepZoom(-1) },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Tools',
      submenu: [
        { label: 'Open Userscripts Folder', click: () => shell.openPath(userscriptsDir()) },
        { label: 'Reload Page (re-run userscripts)', accelerator: 'CmdOrCtrl+Shift+R', click: () => wc().reloadIgnoringCache() },
        { type: 'separator' },
        { label: 'Log Captured Documents', type: 'checkbox', checked: settings.get('debugDocs'), click: (item) => settings.set('debugDocs', item.checked) },
        { label: 'Open Document Log', click: () => openLog() },
        { type: 'separator' },
        { label: 'Developer Tools (Extensiv)', accelerator: isMac ? 'Alt+Cmd+I' : 'Ctrl+Shift+I', click: () => wc().toggleDevTools() },
        { label: 'Developer Tools (Panel)', click: () => panelView.webContents.toggleDevTools() },
        { label: 'Developer Tools (SmartScan)', click: () => scannerView?.webContents.toggleDevTools() },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function openLog() {
  const file = path.join(app.getPath('userData'), 'logs', 'documents.log');
  if (fs.existsSync(file)) shell.openPath(file);
  else dialog.showMessageBox({ message: 'No document log yet. Turn on Tools › Log Captured Documents, then generate a document.' });
}
