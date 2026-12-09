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
  openSettings: () => ipcRenderer.invoke('settings:open'),
  onDocsUpdated: on('docs:updated'),
  onDocFocus: on('docs:focus'),
  onSettingsChanged: on('settings:changed'),
});
