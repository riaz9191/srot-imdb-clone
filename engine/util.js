'use strict';
const fs = require('fs');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CATEGORIES = {
  video: ['mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'm4v', '3gp', 'mpg', 'mpeg', 'ts'],
  audio: ['mp3', 'wav', 'aac', 'flac', 'ogg', 'm4a', 'wma', 'opus'],
  document: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'epub', 'csv', 'odt', 'rtf'],
  program: ['exe', 'msi', 'apk', 'dmg', 'pkg', 'deb', 'rpm', 'appimage', 'bat', 'msix'],
  compressed: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'tgz'],
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'tiff', 'ico', 'heic'],
};

const CATEGORY_FOLDERS = {
  video: 'Video', audio: 'Music', document: 'Documents', program: 'Programs',
  compressed: 'Compressed', image: 'Images', other: 'General',
};

function extOf(name) {
  const m = /\.([a-z0-9]{1,9})$/i.exec(name || '');
  return m ? m[1].toLowerCase() : '';
}

function categorize(name) {
  const ext = extOf(name);
  for (const [cat, list] of Object.entries(CATEGORIES)) if (list.includes(ext)) return cat;
  return 'other';
}

const ALL_EXTS = Object.values(CATEGORIES).flat().filter((e) => !['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'ico', 'bmp', 'txt', 'csv'].includes(e));
/** Does this URL look like a file people would want a download manager for? */
function looksDownloadable(url) {
  try {
    const u = new URL(url);
    if (!/^(https?|ftp):$/.test(u.protocol)) return false;
    return ALL_EXTS.includes(extOf(decodeURIComponent(u.pathname)));
  } catch { return false; }
}

function sanitizeFilename(name) {
  let n = String(name || '')
    .replace(/[\u0000-\u001f<>:"/\\|?*]/g, '_')
    .replace(/^[\s.]+|[\s.]+$/g, '')
    .slice(0, 200);
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = '_' + n;
  return n || 'download';
}

function filenameFromDisposition(cd) {
  if (!cd) return null;
  let m = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(cd);
  if (m) { try { return decodeURIComponent(m[1].trim().replace(/^"|"$/g, '')); } catch { /* fall through */ } }
  m = /filename\s*=\s*"([^"]+)"/.exec(cd) || /filename\s*=\s*([^;]+)/.exec(cd);
  if (m) {
    const raw = m[1].trim();
    // Servers often send UTF-8 bytes as latin1 in this header.
    try { return Buffer.from(raw, 'latin1').toString('utf8'); } catch { return raw; }
  }
  return null;
}

function filenameFromUrl(url) {
  try {
    const u = new URL(url);
    const last = u.pathname.split('/').filter(Boolean).pop();
    if (last) return decodeURIComponent(last);
    return u.hostname;
  } catch { return null; }
}

const MIME_EXT = {
  'video/mp4': 'mp4', 'video/webm': 'webm', 'audio/mpeg': 'mp3', 'application/pdf': 'pdf',
  'application/zip': 'zip', 'image/jpeg': 'jpg', 'image/png': 'png', 'text/html': 'html',
  'application/x-msdownload': 'exe', 'audio/mp4': 'm4a',
};

function pickFilename({ disposition, url, mime }) {
  let name = filenameFromDisposition(disposition) || filenameFromUrl(url) || 'download';
  if (!extOf(name) && mime) {
    const ext = MIME_EXT[String(mime).split(';')[0].trim().toLowerCase()];
    if (ext) name += '.' + ext;
  }
  return sanitizeFilename(name);
}

/** Returns a filename in dir that doesn't collide with existing files, .part files or `taken`. */
function uniqueName(dir, name, taken = new Set()) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let candidate = name;
  for (let i = 1; ; i++) {
    const full = path.join(dir, candidate);
    if (!fs.existsSync(full) && !fs.existsSync(full + '.part') && !taken.has(full.toLowerCase())) return candidate;
    candidate = `${base} (${i})${ext}`;
  }
}

module.exports = {
  sleep, categorize, extOf, looksDownloadable, sanitizeFilename, filenameFromDisposition,
  filenameFromUrl, pickFilename, uniqueName, CATEGORIES, CATEGORY_FOLDERS,
};
