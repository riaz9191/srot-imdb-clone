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
  findDuplicate: (o) => ipcRenderer.invoke('find-duplicate', o),
  refreshUrl: (o) => ipcRenderer.invoke('refresh-url', o),
  hashFile: (o) => ipcRenderer.invoke('hash-file', o),
  listFolder: (o) => ipcRenderer.invoke('list-folder', o),
  grabSite: (o) => ipcRenderer.invoke('grab-site', o),
  addMany: (o) => ipcRenderer.invoke('add-many', o),
  action: (action, ids, extra = {}) => ipcRenderer.invoke('action', { action, ids, ...extra }),
  open: (id, folder = false) => ipcRenderer.invoke('open', { id, folder }),
  chooseDir: (current) => ipcRenderer.invoke('choose-dir', current),
  saveSettings: (s) => ipcRenderer.invoke('save-settings', s),
  copy: (t) => ipcRenderer.invoke('copy', t),
  openExternal: (u) => ipcRenderer.invoke('open-external', u),
  openPath: (p) => ipcRenderer.invoke('open-path', p),
  showMain: () => ipcRenderer.invoke('show-main'),
  toggleWidget: () => ipcRenderer.invoke('toggle-widget'),
  widgetDropUrl: (url) => ipcRenderer.invoke('widget-drop-url', url),
  ytmShow: (bounds) => ipcRenderer.invoke('ytm-show', bounds),
  ytmHide: () => ipcRenderer.invoke('ytm-hide'),
  ytmNav: (action) => ipcRenderer.invoke('ytm-nav', action),
  ytmDownload: (o) => ipcRenderer.invoke('ytm-download', o),
  ytmPlaylist: (o) => ipcRenderer.invoke('ytm-playlist', o),
  ytmDownloadMany: (o) => ipcRenderer.invoke('ytm-download-many', o),
  convertMp3: (o) => ipcRenderer.invoke('convert-mp3', o),
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  onProgress: on('progress'),
  onOpenAdd: on('open-add'),
  onClipboardUrl: on('clipboard-url'),
  onUpdate: on('update-available'),
  onYtmState: on('ytm-state'),
});
