'use strict';
// Sample downloads for screenshots (SROT_DEMO=1). No network traffic.
const crypto = require('crypto');
const { categorize } = require('../engine/util');

const MB = 1024 * 1024;
const GB = 1024 * MB;
const DIR = 'C:\\Users\\Rahim\\Downloads\\Srot';
const FOLDER = { video: 'Video', audio: 'Music', document: 'Documents', program: 'Programs', compressed: 'Compressed', image: 'Images', other: 'General' };

function segs(size, n, fills) {
  const part = Math.floor(size / n);
  return Array.from({ length: n }, (_, i) => {
    const start = i * part;
    const end = i === n - 1 ? size - 1 : start + part - 1;
    return { start, end, pos: Math.floor(start + (end - start + 1) * fills[i % fills.length]) };
  });
}

function seed(manager) {
  const now = Date.now();
  const H = 3600 * 1000;
  const list = [
    { filename: 'ubuntu-24.04.1-desktop-amd64.iso', size: 5.8 * GB, status: 'downloading', fills: [0.82, 0.64, 0.71, 0.55, 0.69, 0.6, 0.58, 0.47], speed: 9.6 * MB, live: 8, ago: 0.3 * H },
    { filename: 'HSC-Physics-Chapter-03-Lecture.mp4', size: 742 * MB, status: 'downloading', fills: [0.41, 0.33, 0.29, 0.22, 0.31, 0.18, 0.26, 0.2], speed: 3.2 * MB, live: 8, ago: 0.2 * H },
    { filename: 'Rabindra-Sangeet-Collection.zip', size: 1.24 * GB, status: 'paused', fills: [0.6, 0.42, 0.5, 0.31], ago: 2 * H },
    { filename: 'Eid-Natok-Special-1080p.mkv', size: 2.1 * GB, status: 'later', fills: [0], ago: 1.1 * H },
    { filename: 'VLC-media-player-3.0.21-win64.exe', size: 42.6 * MB, status: 'completed', ago: 3 * H },
    { filename: 'Python-for-Beginners-Bangla.pdf', size: 18.4 * MB, status: 'completed', ago: 5 * H },
    { filename: 'Sundarbans-Wallpaper-Pack.zip', size: 312 * MB, status: 'later', fills: [0], ago: 6 * H },
    { filename: 'Podcast-Episode-12.mp3', size: 56.2 * MB, status: 'completed', ago: 26 * H },
    { filename: 'Android-Studio-2026.1-windows.exe', size: 1.32 * GB, status: 'error', fills: [0.12, 0.1, 0.15, 0.09], error: 'connection reset by server', ago: 28 * H },
    { filename: 'Annual-Budget-2026.xlsx', size: 2.3 * MB, status: 'completed', ago: 30 * H },
  ];
  manager.items = list.map((x) => {
    const size = Math.round(x.size);
    const cat = categorize(x.filename);
    const n = x.fills ? (x.fills.length === 1 ? 8 : x.fills.length) : 8;
    return {
      id: crypto.randomUUID(),
      url: `https://cdn.example.com/files/${encodeURIComponent(x.filename)}`,
      filename: x.filename,
      dir: `${DIR}\\${FOLDER[cat]}`,
      size, resumable: true,
      segments: x.status === 'completed' ? segs(size, 8, [1]) : segs(size, n, x.fills),
      status: x.status, error: x.error || null, connections: 8, category: cat,
      addedAt: now - x.ago, completedAt: x.status === 'completed' ? now - x.ago + 60000 : null,
      _demo: { speed: x.speed || 0, live: x.live || 0 },
    };
  });

  const orig = manager.publicItem.bind(manager);
  manager.publicItem = (d) => {
    const o = orig(d);
    if (d._demo && d.status === 'downloading') {
      o.speed = d._demo.speed;
      o.liveConnections = d._demo.live;
      o.eta = (d.size - o.downloaded) / o.speed;
    }
    return o;
  };
  manager.activeCount = () => 2;
  clearInterval(manager.ticker);
  manager.save = () => {};
  manager.ticker = setInterval(() => {
    let total = 0;
    for (const d of manager.items) {
      if (d.status !== 'downloading') continue;
      total += d._demo.speed;
      const per = (d._demo.speed / 2) / d.segments.length;
      for (const s of d.segments) s.pos = Math.min(s.end + 1, s.pos + per * (0.6 + Math.random() * 0.8));
    }
    manager.emit('progress', { items: manager.items.map((d) => manager.publicItem(d)), totalSpeed: total, active: 2 });
  }, 500);
}

module.exports = { seed };
