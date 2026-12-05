'use strict';
const { httpFetch } = require('./net');
const { categorize } = require('./util');

const ATTR_RE = /<(?:a|img|video|audio|source)\b[^>]*?\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;

async function grabSite(url, { insecure = false, signal } = {}) {
  const res = await httpFetch(url, { signal }, insecure);
  if (!res.ok) { res.body?.cancel().catch(() => {}); throw new Error(`HTTP ${res.status}`); }
  const html = await res.text();
  const base = new URL(res.url || url);
  const seen = new Map();
  let m;
  while ((m = ATTR_RE.exec(html))) {
    const raw = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (!raw || /^(#|javascript:|mailto:|data:|blob:)/i.test(raw)) continue;
    let u;
    try { u = new URL(raw, base); } catch { continue; }
    if (!/^https?:$/i.test(u.protocol)) continue;
    u.hash = '';
    if (seen.has(u.href)) continue;
    let name = '';
    try { name = decodeURIComponent(u.pathname.split('/').pop()) || ''; } catch { name = ''; }
    if (!name || !/\.[a-z0-9]{2,6}$/i.test(name)) continue;
    seen.set(u.href, { url: u.href, name, category: categorize(name) });
    if (seen.size >= 2000) break;
  }
  return { root: base.href, files: [...seen.values()] };
}

module.exports = { grabSite };
