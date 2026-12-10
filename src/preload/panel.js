// Bridge for the app's own pages (document panel and settings window).
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (cb) => {
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('desk', {
  listDocs: () => ipcRenderer.invoke('docs:list'),
  print: (id, printer) => ipcRenderer.invoke('docs:print', id, printer),
  setType: (id, type) => ipcRenderer.invoke('docs:set-type', id, type),
  removeDoc: (id) => ipcRenderer.invoke('docs:remove', id),
  showFile: (id) => ipcRenderer.invoke('docs:show-file', id),
  listPrinters: () => ipcRenderer.invoke('printers:list'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  patchSettings: (partial) => ipcRenderer.invoke('settings:patch', partial),
  togglePanel: () => ipcRenderer.invoke('panel:toggle'),
  setTab: (tab) => ipcRenderer.invoke('panel:tab', tab),
  reloadScanner: () => ipcRenderer.invoke('scanner:reload'),
  scannerReady: () => ipcRenderer.invoke('scanner:ready'),
  openWms: () => ipcRenderer.invoke('wms:open'),
  onScannerReady: on('scanner:ready'),
  runReport: (params) => ipcRenderer.invoke('reports:run', params),
  reportKeyStatus: () => ipcRenderer.invoke('reports:key-status'),
  setReportKey: (value) => ipcRenderer.invoke('reports:set-key', value),
  clearReportKey: () => ipcRenderer.invoke('reports:clear-key'),
  onReportKeyChanged: on('reports:key-changed'),
  reportCustomers: () => ipcRenderer.invoke('reports:customers'),
  onReportCustomers: on('reports:customers'),
  openSettings: () => ipcRenderer.invoke('settings:open'),
  relaunch: () => ipcRenderer.invoke('app:relaunch'),
  gpuStatus: () => ipcRenderer.invoke('app:gpu'),
  onDocsUpdated: on('docs:updated'),
  onDocFocus: on('docs:focus'),
  onSettingsChanged: on('settings:changed'),
});
