const {
  app, BaseWindow, BrowserWindow, WebContentsView, Menu, ipcMain, session, shell, dialog,
} = require('electron');
const fs = require('fs');
const path = require('path');
const { Settings } = require('./settings');
const { DocumentManager } = require('./documents');

const ROOT = path.join(__dirname, '..');
const PARTITION = 'persist:extensiv';
// Frames on these hosts get the dense/dark CSS and userscripts.
const EXTENSIV_HOSTS = ['extensiv.com', 'secure-wms.com', 'secure.wms.com', '3plcentral.com'];

const args = process.argv.slice(1);
const argUrl = args.find((a) => a.startsWith('--url='))?.slice(6);
const argDebugDocs = args.includes('--debug-docs');

// Separate profile for testing (keeps the real login and settings untouched).
if (process.env.EXTDESK_USER_DATA) app.setPath('userData', process.env.EXTDESK_USER_DATA);

if (!app.requestSingleInstanceLock()) app.quit();

let settings;
let docs;
let win; // BaseWindow
let extensivView;
let panelView;
let settingsWin;

const denseCss = fs.readFileSync(path.join(ROOT, 'inject', 'dense.css'), 'utf8');
const darkCss = fs.readFileSync(path.join(ROOT, 'inject', 'dark.css'), 'utf8');

// ------------------------------------------------------------------ startup

app.whenReady().then(() => {
  settings = new Settings();
  if (argDebugDocs) settings.data.debugDocs = true; // this run only

  const ses = session.fromPartition(PARTITION);
  // Present as plain Chrome so the site doesn't treat the app differently.
  ses.setUserAgent(ses.getUserAgent().replace(/\s(Electron|extensiv-webapp|Extensiv Desk)\/\S+/g, ''));

  docs = new DocumentManager(settings, ses);
  ensureUserscriptsFolder();
  createMainWindow(ses);
  buildMenu();

  docs.on('updated', () => sendToPanels('docs:updated', docs.list()));
  docs.on('focus', (id) => {
    if (!settings.get('panelOpen')) setPanelOpen(true);
    sendToPanels('docs:focus', id);
  });

  settings.on('change', (key, value) => {
    if (key === 'darkMode') broadcastToFrames('extdesk:dark-mode', value);
    if (key === 'anchorGrids') broadcastToFrames('extdesk:anchor-grids', value);
    if (key === 'docTypes' || key === 'letterPrinter' || key === 'labelPrinter') {
      sendToPanels('docs:updated', docs.list());
    }
    if (['darkMode', 'anchorGrids', 'debugDocs', 'panelOpen'].includes(key)) buildMenu();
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
    title: 'Extensiv Desk',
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
  win.on('resize', layout);
  win.on('close', () => settings.set('windowBounds', win.getNormalBounds()));
  win.on('closed', () => { win = null; });

  docs.attach(extensivView.webContents, openInAppWindow);
  extensivView.webContents.on('page-title-updated', (_e, title) => win?.setTitle(`${title} - Extensiv Desk`));
  guardNavigation(extensivView.webContents);

  panelView.webContents.loadFile(path.join(ROOT, 'renderer', 'panel.html'));
  extensivView.webContents.loadURL(argUrl || settings.get('startUrl'));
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

// Width of the collapsed "Documents" strip on the right edge.
const RAIL_WIDTH = 34;

function layout() {
  if (!win) return;
  const { width, height } = win.getContentBounds();
  const open = settings.get('panelOpen');
  const panelWidth = open ? Math.min(settings.get('panelWidth'), Math.floor(width * 0.6)) : RAIL_WIDTH;
  extensivView.setBounds({ x: 0, y: 0, width: width - panelWidth, height });
  panelView.setBounds({ x: width - panelWidth, y: 0, width: panelWidth, height });
}

function setPanelOpen(open) {
  settings.set('panelOpen', open);
  layout();
}

// New tabs that are not documents (other Extensiv screens, help pages...)
// open as in-app windows sharing the same login, never in the browser.
function openInAppWindow(url) {
  const child = new BrowserWindow({
    width: 1200,
    height: 850,
    title: 'Extensiv Desk',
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
    denseCss,
    darkCss,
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
ipcMain.handle('docs:show-file', (_e, id) => { const d = docs.get(id); if (d) shell.showItemInFolder(d.filePath); });
ipcMain.handle('printers:list', async () => {
  const printers = await extensivView.webContents.getPrintersAsync();
  return printers.map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!p.isDefault }));
});
ipcMain.handle('settings:get', () => settings.get());
ipcMain.handle('settings:patch', (_e, partial) => {
  const allowed = ['startUrl', 'letterPrinter', 'labelPrinter', 'darkMode', 'anchorGrids',
    'panelWidth', 'debugDocs', 'documentHosts', 'docTypes'];
  const clean = Object.fromEntries(Object.entries(partial).filter(([k]) => allowed.includes(k)));
  settings.patch(clean);
  if ('panelWidth' in clean) layout();
  return settings.get();
});
ipcMain.handle('panel:toggle', () => setPanelOpen(!settings.get('panelOpen')));
ipcMain.handle('settings:open', () => openSettings());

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
        { label: 'Document Panel', type: 'checkbox', checked: settings.get('panelOpen'), accelerator: 'CmdOrCtrl+\\', click: () => setPanelOpen(!settings.get('panelOpen')) },
        { label: 'Dark Mode', type: 'checkbox', checked: settings.get('darkMode'), accelerator: 'CmdOrCtrl+Shift+D', click: (item) => settings.set('darkMode', item.checked) },
        { label: 'Anchor Grids to Window Bottom', type: 'checkbox', checked: settings.get('anchorGrids'), click: (item) => settings.set('anchorGrids', item.checked) },
        { type: 'separator' },
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => wc().setZoomLevel(0) },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: () => wc().setZoomLevel(wc().getZoomLevel() + 0.5) },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => wc().setZoomLevel(wc().getZoomLevel() - 0.5) },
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
