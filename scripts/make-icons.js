'use strict';
// Renders the Srot logo SVG to every PNG size we need, using a hidden Electron canvas.
// Run with: npm run icons
const { BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const LOGO = fs.readFileSync(path.join(ROOT, 'build', 'logo.svg'), 'utf8');
const TRAY = fs.readFileSync(path.join(ROOT, 'build', 'tray.svg'), 'utf8');

const targets = [
  [LOGO, 512, 'build/icon.png'],
  [TRAY, 32, 'build/tray.png'],
  [LOGO, 16, 'extension/icons/16.png'],
  [LOGO, 32, 'extension/icons/32.png'],
  [LOGO, 48, 'extension/icons/48.png'],
  [LOGO, 128, 'extension/icons/128.png'],
  [LOGO, 64, 'docs/favicon.png'],
  [LOGO, 256, 'docs/logo.png'],
];

module.exports = async function makeIcons(app) {
  const win = new BrowserWindow({ show: false, width: 200, height: 200 });
  await win.loadURL('data:text/html,<html><body></body></html>');
  for (const [svg, size, out] of targets) {
    const dataUrl = await win.webContents.executeJavaScript(`new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = c.height = ${size};
        const g = c.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(img, 0, 0, ${size}, ${size});
        res(c.toDataURL('image/png'));
      };
      img.onerror = rej;
      img.src = 'data:image/svg+xml;base64,' + ${JSON.stringify(Buffer.from(svg).toString('base64'))};
    })`);
    const file = path.join(ROOT, out);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(dataUrl.split(',')[1], 'base64'));
    console.log('wrote', out);
  }
  app.quit();
};
