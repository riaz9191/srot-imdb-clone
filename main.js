'use strict';
const { app, BrowserWindow, WebContentsView, ipcMain, dialog, shell, Tray, Menu, clipboard, Notification, nativeImage, powerSaveBlocker } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { exec } = require('child_process');
const { Manager } = require('./engine/manager');
const { attachYtmAdblock } = require('./engine/ytm-adblock');
const { CATEGORY_FOLDERS, categorize, looksDownloadable } = require('./engine/util');

const REPO = 'riaz9191/srot';
const DEMO = !!process.env.SROT_DEMO;
const SHOTS = process.env.SROT_SHOTS;
const ICONS = !!process.env.SROT_ICONS;

if (DEMO) app.setPath('userData', path.join(app.getPath('temp'), 'srot-demo-' + Date.now()));

let win = null;
let ytmView = null;
let tray = null;
let manager = null;
let quitting = false;
let psbId = null;
let scheduleFiredOn = null;
let scheduleRunning = false;
const popups = new Set();

// ---------- settings ----------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const DEFAULT_SETTINGS = () => ({
  lang: 'bn',
  theme: 'system',
  downloadDir: path.join(app.getPath('downloads'), 'Srot'),
  perCategoryFolders: true,
  connections: 8,
  maxActive: 3,
  speedLimitKB: 0,
  clipboard: true,
  closeToTray: true,
  notify: true,
  browserIntegration: true,
  preventSleep: true,
  insecureTLS: false,
  port: 47149,
  schedule: { enabled: false, time: '02:00', stopTime: '', afterDone: 'none' },
});
let settings = DEFAULT_SETTINGS();
function loadSettings() {
  try {
    const saved = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    settings = { ...DEFAULT_SETTINGS(), ...saved, schedule: { ...DEFAULT_SETTINGS().schedule, ...(saved.schedule || {}) } };
  } catch { /* defaults */ }
}
function saveSettings() {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
}

function dirFor(filename) {
  if (!settings.perCategoryFolders) return settings.downloadDir;
  return path.join(settings.downloadDir, CATEGORY_FOLDERS[categorize(filename)]);
}

// ---------- window ----------
const iconPath = () => path.join(__dirname, 'build', 'icon.png');

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 740,
    minWidth: 860,
    minHeight: 520,
    show: false,
    title: 'Srot — স্রোত',
    icon: iconPath(),
    backgroundColor: '#f6f8f7',
    autoHideMenuBar: true,
    enableLargerThanScreen: !!SHOTS,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: !SHOTS,
    },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => { if (!SHOTS) win.show(); });
  win.on('close', (e) => {
    if (!quitting && settings.closeToTray && tray) { e.preventDefault(); win.hide(); }
  });
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function ytmState() {
  if (!ytmView || ytmView.webContents.isDestroyed()) {
    return { url: 'https://music.youtube.com/', title: 'YouTube Music', canGoBack: false, canGoForward: false };
  }
  const wc = ytmView.webContents;
  return {
    url: wc.getURL() || 'https://music.youtube.com/',
    title: wc.getTitle() || 'YouTube Music',
    canGoBack: wc.navigationHistory.canGoBack(),
    canGoForward: wc.navigationHistory.canGoForward(),
  };
}

function ensureYtmView() {
  if (ytmView && !ytmView.webContents.isDestroyed()) return ytmView;
  ytmView = new WebContentsView({
    webPreferences: {
      partition: 'persist:ytm',
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const wc = ytmView.webContents;
  wc.userAgent = wc.userAgent.replace(/\sElectron\/\S+/g, '');
  attachYtmAdblock(ytmView);
  wc.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  const pushState = () => send('ytm-state', ytmState());
  wc.on('did-navigate', pushState);
  wc.on('did-navigate-in-page', pushState);
  wc.on('page-title-updated', pushState);
  wc.loadURL('https://music.youtube.com');
  return ytmView;
}

function openAddPopup(payload) {
  const offset = (popups.size % 5) * 28;
  const popupWin = new BrowserWindow({
    width: 500,
    height: 468,
    minWidth: 420,
    minHeight: 380,
    resizable: true,
    minimizable: false,
    maximizable: false,
    alwaysOnTop: true,
    show: false,
    title: settings.lang === 'bn' ? 'স্রোত — নতুন ডাউনলোড' : 'Srot — Download File Info',
    icon: iconPath(),
    backgroundColor: '#f6f8f7',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  popups.add(popupWin);
  popupWin.removeMenu();
  if (offset) {
    const [x, y] = popupWin.getPosition();
    popupWin.setPosition(x + offset, y + offset);
  }
  popupWin.loadFile(path.join(__dirname, 'renderer', 'popup.html'));
  popupWin.once('ready-to-show', () => {
    popupWin.show();
    popupWin.focus();
  });
  popupWin.webContents.once('did-finish-load', () => {
    if (!popupWin.isDestroyed()) popupWin.webContents.send('open-add', payload);
  });
  popupWin.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  popupWin.on('closed', () => popups.delete(popupWin));
}

function createTray() {
  try {
    const img = nativeImage.createFromPath(path.join(__dirname, 'build', 'tray.png'));
    tray = new Tray(img.isEmpty() ? nativeImage.createFromPath(iconPath()).resize({ width: 16, height: 16 }) : img);
  } catch { return; }
  tray.setToolTip('Srot — স্রোত ডাউনলোড ম্যানেজার');
  const bn = () => settings.lang === 'bn';
  const rebuild = () => tray.setContextMenu(Menu.buildFromTemplate([
    { label: bn() ? 'স্রোত খুলুন' : 'Open Srot', click: showWindow },
    { label: bn() ? 'নতুন ডাউনলোড…' : 'Add URL…', click: () => { showWindow(); send('open-add', {}); } },
    { type: 'separator' },
    { label: bn() ? 'সব থামান' : 'Pause all', click: () => manager.pauseAll() },
    { type: 'separator' },
    { label: bn() ? 'বন্ধ করুন' : 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
  rebuild();
  tray.on('click', showWindow);
  tray.rebuild = rebuild;
}

// ---------- clipboard ----------
let lastClip = '';
let clipboardWarningShown = false;
function readClipboardText() {
  const text = clipboard.readText();
  if (typeof text !== 'string') {
    if (!clipboardWarningShown) console.warn('Clipboard returned a non-text value; skipping clipboard check.');
    clipboardWarningShown = true;
    return null;
  }
  clipboardWarningShown = false;
  return text;
}

function watchClipboard() {
  lastClip = readClipboardText() ?? '';
  setInterval(() => {
    if (!settings.clipboard) return;
    const text = readClipboardText();
    if (text === null) return;
    const t = text.trim();
    if (!t || t === lastClip) return;
    lastClip = t;
    if (!t.includes('\n') && looksDownloadable(t)) send('clipboard-url', { url: t });
  }, 1200);
}

// ---------- browser extension bridge ----------
function startBridge() {
  const server = http.createServer((req, res) => {
    const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    // Only our extension sends this header; a plain web page would need a CORS preflight we never approve.
    if (req.headers['x-srot'] !== '1') return reply(403, { error: 'forbidden' });
    if (req.method === 'GET' && req.url === '/ping') return reply(200, { app: 'srot', version: app.getVersion(), enabled: settings.browserIntegration });
    if (req.method === 'POST' && req.url === '/add') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
      req.on('end', () => {
        try {
          const o = JSON.parse(body);
          if (!/^(https?|ftp):\/\//i.test(o.url || '')) return reply(400, { error: 'bad url' });
          openAddPopup({ url: o.url, referrer: o.referrer, cookies: o.cookies, userAgent: o.userAgent, filename: o.filename, fromBrowser: true });
          reply(200, { ok: true });
        } catch { reply(400, { error: 'bad json' }); }
      });
      return;
    }
    reply(404, { error: 'not found' });
  });
  server.on('error', (e) => console.error('bridge error', e.message));
  server.listen(settings.port, '127.0.0.1');
}

// ---------- scheduler ----------
function hhmm(d = new Date()) { return d.toTimeString().slice(0, 5); }
function tickSchedule() {
  const s = settings.schedule;
  if (!s.enabled) return;
  const today = new Date().toDateString();
  if (hhmm() === s.time && scheduleFiredOn !== today) {
    scheduleFiredOn = today;
    scheduleRunning = true;
    manager.startQueue();
    notify(settings.lang === 'bn' ? 'সময়সূচি অনুযায়ী সারি শুরু হয়েছে' : 'Scheduled queue started', '');
  }
  if (s.stopTime && hhmm() === s.stopTime && scheduleRunning) {
    scheduleRunning = false;
    manager.pauseAll();
  }
}
function afterQueueDone() {
  if (!scheduleRunning) return;
  scheduleRunning = false;
  const action = settings.schedule.afterDone;
  const win32 = process.platform === 'win32';
  const cmds = {
    shutdown: win32 ? 'shutdown /s /t 60' : `osascript -e 'tell app "System Events" to shut down'`,
    sleep: win32 ? 'rundll32.exe powrprof.dll,SetSuspendState 0,1,0' : 'pmset sleepnow',
  };
  if (action === 'quit') { quitting = true; app.quit(); }
  else if (cmds[action]) exec(cmds[action]);
}

// ---------- misc ----------
function notify(title, body) {
  if (!settings.notify || !Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: iconPath() });
  n.show();
  return n;
}

function updatePowerBlock() {
  const busy = manager.activeCount() > 0 && settings.preventSleep;
  if (busy && psbId === null) psbId = powerSaveBlocker.start('prevent-app-suspension');
  if (!busy && psbId !== null) { powerSaveBlocker.stop(psbId); psbId = null; }
}

async function checkUpdate() {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { 'User-Agent': 'Srot' } });
    if (!res.ok) return null;
    const j = await res.json();
    const latest = String(j.tag_name || '').replace(/^v/, '');
    const cmp = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
    if (latest && cmp(latest, app.getVersion()) > 0) return { version: latest, url: j.html_url };
  } catch { /* offline */ }
  return null;
}

// ---------- IPC ----------
function registerIpc() {
  ipcMain.handle('init', () => ({
    settings, version: app.getVersion(), platform: process.platform, demo: DEMO,
    snapshot: manager.snapshot(),
    extensionDir: app.isPackaged ? path.join(process.resourcesPath, 'extension') : path.join(__dirname, 'extension'),
  }));
  ipcMain.handle('probe', async (_e, { url, referrer, cookies, userAgent }) => {
    try {
      const info = await manager.probe(url, { referrer, cookies, userAgent });
      return { ok: true, ...info, dir: dirFor(info.filename), category: categorize(info.filename) };
    } catch (e) { return { ok: false, error: e.name === 'AbortError' ? 'timeout' : e.message }; }
  });
  ipcMain.handle('dir-for', (_e, filename) => dirFor(filename));
  ipcMain.handle('list-folder', async (_e, { url, recursive }) => {
    try {
      const r = await manager.listFolder(url, { recursive });
      return { ok: true, ...r, dir: path.join(settings.downloadDir, r.name.replace(/[<>:"/\\|?*]/g, '_')) };
    } catch (e) { return { ok: false, error: e.name === 'AbortError' ? 'timeout' : (e.cause?.code ? `${e.message} (${e.cause.code})` : e.message) }; }
  });
  ipcMain.handle('add-many', (_e, { files, dir, keepFolders, start, connections }) => {
    const list = files.map((f) => ({
      url: f.url,
      filename: f.name,
      dir: keepFolders && f.rel ? path.join(dir, ...f.rel.split('/').map((x) => x.replace(/[<>:"\\|?*]/g, '_'))) : dir,
      size: f.size,
    }));
    return { ok: true, added: manager.addMany(list, { start, connections }) };
  });
  ipcMain.handle('add', (_e, o) => {
    try { manager.add(o); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('action', async (_e, { action, ids = [], deleteFile }) => {
    for (const id of ids) {
      if (action === 'resume') manager.resume(id);
      else if (action === 'pause') manager.pause(id);
      else if (action === 'remove') await manager.remove(id, deleteFile);
      else if (action === 'restart') await manager.restart(id);
    }
    if (action === 'pauseAll') manager.pauseAll();
    if (action === 'startQueue') manager.startQueue();
    if (action === 'stopQueue') manager.stopQueue();
    return true;
  });
  ipcMain.handle('open', (_e, { id, folder }) => {
    const d = manager.get(id);
    if (!d) return;
    const full = path.join(d.dir, d.filename);
    if (folder) shell.showItemInFolder(fs.existsSync(full) ? full : d.dir);
    else shell.openPath(full);
  });
  ipcMain.handle('choose-dir', async (e, current) => {
    const parent = BrowserWindow.fromWebContents(e.sender) || win;
    const r = await dialog.showOpenDialog(parent, { defaultPath: current, properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('show-main', () => showWindow());
  ipcMain.handle('save-settings', (_e, s) => {
    const portChanged = s.port && s.port !== settings.port;
    settings = { ...settings, ...s, schedule: { ...settings.schedule, ...(s.schedule || {}) } };
    saveSettings();
    manager.setSpeedLimit(settings.speedLimitKB);
    manager.pump();
    tray?.rebuild?.();
    return { settings, restartNeeded: !!portChanged };
  });
  ipcMain.handle('copy', (_e, text) => clipboard.writeText(text));
  ipcMain.handle('open-external', (_e, url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });
  ipcMain.handle('open-path', (_e, p) => shell.openPath(p));
  ipcMain.handle('ytm-show', (_e, bounds) => {
    if (!win || win.isDestroyed()) return ytmState();
    const view = ensureYtmView();
    if (!win.contentView.children.includes(view)) win.contentView.addChildView(view);
    view.setBounds({
      x: Math.max(0, Math.round(bounds.x)),
      y: Math.max(0, Math.round(bounds.y)),
      width: Math.max(0, Math.round(bounds.width)),
      height: Math.max(0, Math.round(bounds.height)),
    });
    view.setVisible(true);
    return ytmState();
  });
  ipcMain.handle('ytm-hide', () => {
    if (ytmView && !ytmView.webContents.isDestroyed()) ytmView.setVisible(false);
  });
  ipcMain.handle('ytm-nav', (_e, action) => {
    if (!ytmView || ytmView.webContents.isDestroyed()) return;
    const wc = ytmView.webContents;
    if (action === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    else if (action === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    else if (action === 'reload') wc.reload();
    else if (action === 'home') wc.loadURL('https://music.youtube.com');
  });
  ipcMain.handle('ytm-download', (_e, { url, title, format } = {}) => {
    try {
      const st = ytmState();
      const targetUrl = url || st.url;
      const targetTitle = title || st.title;
      const d = manager.addYtm({
        url: targetUrl,
        title: targetTitle,
        format: format || 'm4a',
        dir: dirFor('song.' + (format || 'm4a')),
      });
      return { ok: true, id: d.id };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });
  ipcMain.handle('check-update', () => checkUpdate());
}

// ---------- startup ----------
const gotLock = DEMO || ICONS || app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', showWindow);
  app.whenReady().then(async () => {
    if (ICONS) return require('./scripts/make-icons')(app);
    app.setAppUserModelId('io.github.srot');
    loadSettings();
    if (DEMO) settings.downloadDir = 'C:\\Users\\Rahim\\Downloads\\Srot';
    manager = new Manager({
      stateFile: path.join(app.getPath('userData'), 'downloads.json'),
      binDir: path.join(app.getPath('userData'), 'bin'),
      getSettings: () => settings,
    });
    manager.setSpeedLimit(settings.speedLimitKB);
    if (DEMO) require('./scripts/demo').seed(manager);

    manager.on('progress', (p) => { send('progress', p); updatePowerBlock(); });
    manager.on('changed', () => send('progress', { ...manager.snapshot(), live: true }));
    manager.on('completed', (d) => {
      const n = notify(settings.lang === 'bn' ? 'ডাউনলোড সম্পন্ন ✓' : 'Download complete ✓', d.filename);
      n?.on('click', () => shell.openPath(path.join(d.dir, d.filename)));
    });
    manager.on('failed', (d) => notify(settings.lang === 'bn' ? 'ডাউনলোড ব্যর্থ' : 'Download failed', `${d.filename}: ${d.error}`));
    manager.on('idle', afterQueueDone);

    registerIpc();
    createWindow();
    if (SHOTS) { require('./scripts/shots')(win, SHOTS, app); return; }
    createTray();
    if (!DEMO) {
      watchClipboard();
      startBridge();
      setInterval(tickSchedule, 15000);
      setTimeout(async () => { const u = await checkUpdate(); if (u) send('update-available', u); }, 5000);
    }
  });

  app.on('before-quit', async (e) => {
    quitting = true;
    if (manager && manager.activeCount() && !manager._shuttingDown) {
      e.preventDefault();
      manager._shuttingDown = true;
      await manager.shutdown();
      app.quit();
    }
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin' || DEMO) app.quit(); });
  app.on('activate', showWindow);
}
