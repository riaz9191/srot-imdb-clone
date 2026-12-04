'use strict';
// Captures landing-page screenshots from the real UI with demo data.
// Run with: npm run shots
const fs = require('fs');
const path = require('path');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async function shots(win, outDir, app) {
  fs.mkdirSync(outDir, { recursive: true });
  win.setContentSize(1280, 780);
  win.center();
  win.showInactive();
  await new Promise((r) => (win.webContents.isLoading() ? win.webContents.once('did-finish-load', r) : r()));
  await wait(1200);
  win.webContents.on('console-message', (e) => console.log('console:', e.message || e));
  const js = (code) => win.webContents.executeJavaScript(code);
  // crops are in the 1920-wide screenshot's pixels; used as close-ups on the landing page
  // close-ups: [file, CSS selector, aspect]; taken zoomed in so they stay sharp on high-DPI screens
  const CROPS = {
    'main-dark': [['crop-speed', '#list', 1.45]],
    'add-bn': [['crop-add', '#add-form .modal-body', 1.45]],
    'schedule-bn': [['crop-schedule', '#settings-panes', 1.45]],
    'settings-bn': [['crop-connections', '#settings-panes', 1.45]],
    'folder-bn': [['crop-folder', '#folder-form .modal-body', 1.45]],
  };
  const ZOOM = 2;
  const closeUps = async (name) => {
    if (!CROPS[name]) return;
    const [cw, ch] = win.getContentSize();
    win.setContentSize(cw * ZOOM, ch * ZOOM);
    win.webContents.setZoomFactor(ZOOM);
    await wait(1200);
    win.webContents.invalidate();
    await wait(300);
    const img = await win.webContents.capturePage();
    const scale = img.getSize().width / win.getContentSize()[0];
    console.log('closeup canvas', img.getSize(), win.getContentSize());
    for (const [cname, sel, aspect] of CROPS[name]) {
      const r = await win.webContents.executeJavaScript(`(() => { const b = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; })()`);
      const k = ZOOM * scale; // CSS px -> captured px
      const width = Math.round(r.w * k);
      const height = Math.round(Math.min(r.h * k, width / aspect));
      fs.writeFileSync(path.join(outDir, cname + '.jpg'), img.crop({ x: Math.round(r.x * k), y: Math.round(r.y * k), width, height }).toJPEG(90));
      console.log('crop', cname, width + 'x' + height);
    }
    win.webContents.setZoomFactor(1);
    win.setContentSize(cw, ch);
    await wait(600);
  };
  const snap = async (name) => {
    await wait(700);
    win.webContents.invalidate();
    await wait(300);
    const img = await win.webContents.capturePage();
    const sized = img.resize({ width: 1280 * 1.5, quality: 'best' });
    fs.writeFileSync(path.join(outDir, name + '.jpg'), sized.toJPEG(86));
    await closeUps(name);
    console.log('shot', name);
  };
  const firstOf = (status) => `window.__demo.S.items.find(d => d.status === '${status}').id`;

  // 1. main window, Bangla, light, a running download selected
  await js(`window.__demo.saveSettings({ lang: 'bn', theme: 'light' })`);
  await js(`window.__demo.select([${firstOf('downloading')}])`);
  await snap('main-bn');

  // 2. add-download dialog
  await js(`(() => {
    window.__demo.openAdd({});
    document.querySelector('#add-url').value = 'https://cdn.example.com/courses/bangla-typing-tutorial.mp4';
    document.querySelector('#add-name').value = 'bangla-typing-tutorial.mp4';
    document.querySelector('#add-dir').value = 'C:\\\\Users\\\\Rahim\\\\Downloads\\\\Srot\\\\Video';
    window.__demo.setProbeCard('video', 'ভিডিও · ৩৮৪ এমবি', 'থামিয়ে আবার চালু করা যাবে', 'ok');
    document.activeElement.blur();
  })()`);
  await snap('add-bn');
  await js(`window.__demo.closeModals()`);

  // 3. settings: connections and scheduler
  await js(`window.__demo.openSettings('connection')`);
  await snap('settings-bn');
  await js(`window.__demo.closeModals()`);
  await js(`window.__demo.S.settings.schedule = { enabled: true, time: '02:00', stopTime: '07:30', afterDone: 'shutdown' }; window.__demo.openSettings('schedule')`);
  await snap('schedule-bn');
  await js(`window.__demo.closeModals()`);

  // 3b. folder download against a local BDIX-style index page (real listing code, no internet)
  const http = require('http');
  const eps = ['01', '02', '03', '04', '05', '06', '07', '08'];
  const page = (body) => `<html><body><h1>Index of /Data/TV Series/</h1><pre><a href="../">../</a>\n${body}</pre></body></html>`;
  const folderServer = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (req.url.includes('Season%201')) res.end(page(eps.map((e) => `<a href="Bhoot.Bangla.S01E${e}.1080p.WEB-DL.mkv">x</a>`).join('\n') + '<a href="Bhoot.Bangla.S01.Subtitles.zip">s</a>'));
    else res.end(page('<a href="Season%201/">Season 1/</a>\n<a href="Poster.jpg">Poster.jpg</a>\n<a href="Trailer.mp4">Trailer.mp4</a>'));
  });
  await new Promise((r) => folderServer.listen(0, '127.0.0.1', r));
  const furl = `http://127.0.0.1:${folderServer.address().port}/Data/TV%20Series/Bhoot%20Bangla/`;
  await js(`(() => { window.__demo.openFolder({}); document.querySelector('#folder-recursive').checked = true; document.querySelector('#folder-url').value = ${JSON.stringify(furl)}; document.querySelector('#folder-find').click(); })()`);
  await wait(1500);
  const listed = await js(`document.querySelectorAll('#folder-list .fl-row').length`);
  console.log('folder rows listed:', listed);
  await js(`(() => { const u = document.querySelector('#folder-url'); u.value = 'http://172.16.50.4/Data/TV%20Series/Bhoot%20Bangla/'; document.querySelector('#folder-dir').value = 'C:\\\\Users\\\\Rahim\\\\Downloads\\\\Srot\\\\Bhoot Bangla'; document.activeElement.blur(); })()`);
  await snap('folder-bn');
  await js(`window.__demo.closeModals()`);
  folderServer.close();

  // 4. dark theme
  await js(`window.__demo.saveSettings({ theme: 'dark' })`);
  await js(`window.__demo.select([window.__demo.S.items.filter(d => d.status === 'downloading')[1].id])`);
  await snap('main-dark');

  // 5. English
  await js(`window.__demo.saveSettings({ lang: 'en', theme: 'light' })`);
  await js(`window.__demo.select([${firstOf('paused')}])`);
  await snap('main-en');

  // smaller copies for srcset, so phones and the landing page don't fetch full-size images
  const { nativeImage } = require('electron');
  for (const f of fs.readdirSync(outDir)) {
    if (!/^[a-z-]+\.jpg$/.test(f)) continue;
    const img = nativeImage.createFromPath(path.join(outDir, f));
    for (const w of [720, 1280]) {
      if (img.getSize().width <= w) continue;
      fs.writeFileSync(path.join(outDir, f.replace('.jpg', `-${w}.jpg`)), img.resize({ width: w, quality: 'best' }).toJPEG(84));
    }
  }
  app.quit();
};
