'use strict';
/**
 * Lists the files in a server folder: an HTML index page (Apache, nginx, h5ai,
 * the usual BDIX file servers) or an FTP directory. Optionally walks subfolders.
 */
const { httpFetch, isFtp, ftpConnect } = require('./net');
const { buildHeaders } = require('./task');
const { categorize } = require('./util');

const MAX_FILES = 5000;

function decodeSafe(s) { try { return decodeURIComponent(s); } catch { return s; } }

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", apos: "'" };
const unescapeHtml = (s) => s.replace(/&(amp|lt|gt|quot|#39|apos);/g, (_, k) => ENTITIES[k]);

/** Links on an index page that point below `base`: files and subfolders. */
function parseIndex(html, base) {
  const baseUrl = new URL(base);
  const files = new Map();
  const dirs = new Set();
  const re = /<a\s[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let m;
  while ((m = re.exec(html))) {
    const raw = unescapeHtml((m[1] ?? m[2] ?? m[3] ?? '').trim());
    if (!raw || raw.startsWith('#') || raw.startsWith('?') || /^(javascript|mailto):/i.test(raw)) continue;
    let u;
    try { u = new URL(raw, baseUrl); } catch { continue; }
    if (u.origin !== baseUrl.origin) continue;
    u.hash = '';
    if (u.search) continue; // sort links like ?C=N;O=D
    if (!u.pathname.startsWith(baseUrl.pathname) || u.pathname === baseUrl.pathname) continue; // parent or self
    if (u.pathname.endsWith('/')) dirs.add(u.href);
    else files.set(u.href, decodeSafe(u.pathname.split('/').pop()));
  }
  return { files, dirs: [...dirs] };
}

async function listHttp(url, o, depth, root, out, seen, subdirs) {
  if (seen.has(url) || out.length >= MAX_FILES) return;
  seen.add(url);
  const res = await httpFetch(url, { headers: buildHeaders({ referrer: o.referrer, cookies: o.cookies }), signal: o.signal }, o.insecure);
  if (!res.ok) { res.body?.cancel().catch(() => {}); throw new Error(`HTTP ${res.status}`); }
  const type = res.headers.get('content-type') || '';
  if (!/html/i.test(type)) { res.body?.cancel().catch(() => {}); throw new Error('not a folder page'); }
  let base = res.url || url;
  if (!new URL(base).pathname.endsWith('/')) base = base.replace(/[^/]*$/, ''); // a page like /files/index.html
  if (!root.value) root.value = base;
  const { files, dirs } = parseIndex(await res.text(), base);
  if (depth === 0 && subdirs) {
    for (const d of dirs) {
      const seg = new URL(d).pathname.split('/').filter(Boolean).pop() || d;
      subdirs.push({ url: d, name: decodeSafe(seg) });
    }
  }
  for (const [href, name] of files) {
    if (out.length >= MAX_FILES) break;
    out.push({ url: href, name, rel: relDir(root.value, href), size: null, category: categorize(name) });
  }
  if (o.recursive && depth < o.maxDepth) {
    for (const d of dirs) await listHttp(d, o, depth + 1, root, out, seen, subdirs);
  }
}

function relDir(rootUrl, fileUrl) {
  const rp = new URL(rootUrl).pathname;
  const fp = new URL(fileUrl).pathname;
  const rest = fp.slice(rp.length).split('/').slice(0, -1).map(decodeSafe);
  return rest.join('/');
}

async function listFtp(url, o) {
  const u = new URL(url.endsWith('/') ? url : url + '/');
  const { client, path, done } = await ftpConnect(u.href, o.signal);
  const out = [];
  const subdirs = [];
  try {
    const walk = async (dir, rel, depth) => {
      const list = await client.list(dir);
      for (const e of list) {
        if (out.length >= MAX_FILES) return;
        if (e.name === '.' || e.name === '..') continue;
        const relPath = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory) {
          if (depth === 0) {
            const dirUrl = new URL(relPath.split('/').map(encodeURIComponent).join('/') + '/', u).href;
            subdirs.push({ url: dirUrl, name: e.name });
          }
          if (o.recursive && depth < o.maxDepth) await walk(`${dir.replace(/\/$/, '')}/${e.name}`, relPath, depth + 1);
        } else if (e.isFile) {
          const fileUrl = new URL(relPath.split('/').map(encodeURIComponent).join('/'), u).href;
          out.push({ url: fileUrl, name: e.name, rel, size: e.size || null, category: categorize(e.name) });
        }
      }
    };
    await walk(path, '', 0);
  } finally { done(); }
  return { root: u.href, files: out, dirs: subdirs };
}

/**
 * @param {string} url  a folder page or ftp:// folder
 * @param {{recursive?: boolean, maxDepth?: number, insecure?: boolean, signal?: AbortSignal, referrer?: string, cookies?: string}} o
 * @returns {Promise<{root: string, name: string, files: Array<{url, name, rel, size, category}>, dirs: Array<{url, name}>}>}
 */
async function listFolder(url, o = {}) {
  const opts = { recursive: false, maxDepth: 4, ...o };
  let result;
  if (isFtp(url)) result = await listFtp(url, opts);
  else {
    const out = [];
    const subdirs = [];
    const root = { value: null };
    await listHttp(url, opts, 0, root, out, new Set(), subdirs);
    result = { root: root.value || url, files: out, dirs: subdirs };
  }
  const segs = new URL(result.root).pathname.split('/').filter(Boolean);
  result.name = segs.length ? decodeSafe(segs[segs.length - 1]) : new URL(result.root).hostname;
  result.truncated = result.files.length >= MAX_FILES;
  return result;
}

module.exports = { listFolder, parseIndex };
