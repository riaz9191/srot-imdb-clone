'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (cb) => {
  const h = (_e, p) => cb(p);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
};

contextBridge.exposeInMainWorld('srot', {
  init: () => ipcRenderer.invoke('init'),
  probe: (o) => ipcRenderer.invoke('probe', o),
  dirFor: (name) => ipcRenderer.invoke('dir-for', name),
  add: (o) => ipcRenderer.invoke('add', o),
  listFolder: (o) => ipcRenderer.invoke('list-folder', o),
  addMany: (o) => ipcRenderer.invoke('add-many', o),
  action: (action, ids, extra = {}) => ipcRenderer.invoke('action', { action, ids, ...extra }),
  open: (id, folder = false) => ipcRenderer.invoke('open', { id, folder }),
  chooseDir: (current) => ipcRenderer.invoke('choose-dir', current),
  saveSettings: (s) => ipcRenderer.invoke('save-settings', s),
  copy: (t) => ipcRenderer.invoke('copy', t),
  openExternal: (u) => ipcRenderer.invoke('open-external', u),
  openPath: (p) => ipcRenderer.invoke('open-path', p),
  showMain: () => ipcRenderer.invoke('show-main'),
  ytmShow: (bounds) => ipcRenderer.invoke('ytm-show', bounds),
  ytmHide: () => ipcRenderer.invoke('ytm-hide'),
  ytmNav: (action) => ipcRenderer.invoke('ytm-nav', action),
  ytmDownload: (o) => ipcRenderer.invoke('ytm-download', o),
  ytmMediaCmd: (o) => ipcRenderer.invoke('ytm-media-cmd', o),
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  onProgress: on('progress'),
  onOpenAdd: on('open-add'),
  onClipboardUrl: on('clipboard-url'),
  onUpdate: on('update-available'),
  onYtmState: on('ytm-state'),
  onYtmMedia: on('ytm-media'),
});
