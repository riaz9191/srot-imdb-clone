'use strict';
/* global window, document, I18N */
const api = window.srot;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) el.append(k.nodeType ? k : document.createTextNode(k));
  return el;
};
const icon = (name) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', '#i-' + name);
  s.append(u);
  return s;
};

const S = {
  settings: {}, version: '', extensionDir: '',
  items: [], totalSpeed: 0, active: 0,
  filter: 'all', search: '', sort: { key: 'addedAt', dir: -1 },
  selected: new Set(), anchor: null,
  update: null,
};

// ---------- i18n & formatting ----------
const L = () => I18N[S.settings.lang] || I18N.bn;
const t = (k) => L()[k] ?? I18N.en[k] ?? k;
const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
const num = (x) => S.settings.lang === 'bn' ? String(x).replace(/\d/g, (d) => BN_DIGITS[d]) : String(x);
function fmtSize(b) {
  if (b == null || isNaN(b)) return '—';
  const u = L().units;
  let i = 0;
  let v = b;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  const s = i === 0 ? String(Math.round(v)) : v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
  return `${num(s)} ${u[i]}`;
}
const fmtSpeed = (b) => (b > 0 ? fmtSize(b) + L().perSec : '—');
function fmtEta(sec) {
  if (sec == null || !isFinite(sec)) return '—';
  sec = Math.max(0, Math.round(sec));
  const hh = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60), ss = sec % 60;
  if (hh) return `${num(hh)}${L().h} ${num(mm)}${L().m}`;
  if (mm) return `${num(mm)}${L().m} ${num(ss)}${L().s}`;
  return `${num(ss)}${L().s}`;
}
function fmtDate(ms) {
  if (!ms) return '—';
  const d = new Date(ms);
  const now = new Date();
  const time = d.toLocaleTimeString(S.settings.lang === 'bn' ? 'bn-BD' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `${t('today')} ${time}`;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `${t('yesterday')} ${time}`;
  return d.toLocaleDateString(S.settings.lang === 'bn' ? 'bn-BD' : 'en-GB', { day: 'numeric', month: 'short' });
}
const pct = (d) => (d.status === 'completed' ? 100 : d.size ? Math.min(100, (d.downloaded / d.size) * 100) : 0);

function applyI18n(root = document) {
  document.documentElement.lang = S.settings.lang;
  $$('[data-t]', root).forEach((el) => { el.textContent = t(el.dataset.t); });
  $$('[data-tp]', root).forEach((el) => { el.placeholder = t(el.dataset.tp); });
  $('#lang-label').textContent = S.settings.lang === 'bn' ? 'EN' : 'বাং';
}

function applyTheme() {
  let th = S.settings.theme;
  if (th === 'system') th = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = th;
}
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

// ---------- filtering ----------
const FILTERS = {
  all: () => true,
  active: (d) => d.status === 'downloading' || d.status === 'connecting',
  unfinished: (d) => d.status !== 'completed',
  finished: (d) => d.status === 'completed',
  queue: (d) => d.status === 'queued' || d.status === 'later',
};
const CATS = ['video', 'audio', 'document', 'program', 'compressed', 'image', 'other'];
const STATUS_ORDER = { downloading: 0, connecting: 1, queued: 2, later: 3, paused: 4, error: 5, completed: 6 };
function matches(d, f) { return ['ytm', 'yt', 'library', 'analytics', 'grabber'].includes(f) ? false : f.startsWith('cat:') ? d.category === f.slice(4) : FILTERS[f](d); }
function visibleItems() {
  const q = S.search.trim().toLowerCase();
  const list = S.items.filter((d) => matches(d, S.filter) && (!q || d.filename.toLowerCase().includes(q) || d.url.toLowerCase().includes(q)));
  const { key, dir } = S.sort;
  const val = {
    name: (d) => d.filename.toLowerCase(), size: (d) => d.size ?? -1, progress: pct, speed: (d) => d.speed,
    eta: (d) => d.eta ?? Infinity, status: (d) => STATUS_ORDER[d.status], addedAt: (d) => d.addedAt,
  }[key];
  return list.sort((a, b) => { const x = val(a), y = val(b); return (x < y ? -1 : x > y ? 1 : 0) * dir; });
}

// ---------- sidebar ----------
function renderSidebar() {
  const sb = $('#sidebar');
  const item = (key, ic, label) => {
    const count = S.items.filter((d) => matches(d, key)).length;
    return h('button', { class: 'side-item' + (S.filter === key ? ' on' : ''), onclick: () => { S.filter = key; S.selected.clear(); renderAll(); } },
      icon(ic), h('span', {}, label), h('span', { class: 'count' }, count ? num(count) : ''));
  };
  sb.replaceChildren(
    h('div', { class: 'side-title' }, t('status')),
    item('all', 'all', t('all')), item('active', 'active', t('active')), item('unfinished', 'unfinished', t('unfinished')),
    item('finished', 'finished', t('finished')), item('queue', 'queue', t('queue')),
    h('div', { class: 'side-title' }, t('types')),
    ...CATS.map((c) => item('cat:' + c, c, t(c))),
    h('div', { class: 'side-title' }, t('ytmSection')),
    h('button', { class: 'side-item' + (S.filter === 'ytm' ? ' on' : ''), onclick: () => { S.filter = 'ytm'; S.selected.clear(); renderAll(); } },
      icon('audio'), h('span', {}, t('ytm'))),
    h('button', { class: 'side-item' + (S.filter === 'yt' ? ' on' : ''), onclick: () => { S.filter = 'yt'; S.selected.clear(); renderAll(); } },
      icon('video'), h('span', {}, t('yt'))),
    h('div', { class: 'side-title' }, t('proSection')),
    h('button', { class: 'side-item' + (S.filter === 'library' ? ' on' : ''), onclick: () => { S.filter = 'library'; S.selected.clear(); renderAll(); } },
      icon('audio'), h('span', {}, t('library'))),
    h('button', { class: 'side-item' + (S.filter === 'analytics' ? ' on' : ''), onclick: () => { S.filter = 'analytics'; S.selected.clear(); renderAll(); } },
      icon('active'), h('span', {}, t('analytics'))),
    h('button', { class: 'side-item' + (S.filter === 'grabber' ? ' on' : ''), onclick: () => { S.filter = 'grabber'; S.selected.clear(); renderAll(); } },
      icon('globe'), h('span', {}, t('grabber'))),
  );
}

// ---------- list ----------
const COLS = [['name', 'colName'], ['size', 'colSize'], ['progress', 'colProgress'], ['speed', 'colSpeed'], ['eta', 'colEta'], ['addedAt', 'colAdded']];
function renderHead() {
  $('#list-head').className = 'list-head cols';
  $('#list-head').replaceChildren(...COLS.map(([k, label]) => h('div', {
    class: (S.sort.key === k ? 'sorted ' : '') + (k === 'addedAt' ? 'h-added' : ''),
    onclick: () => { S.sort = { key: k, dir: S.sort.key === k ? -S.sort.dir : (k === 'name' ? 1 : -1) }; renderAll(); },
  }, t(label) + (S.sort.key === k ? (S.sort.dir > 0 ? ' ↑' : ' ↓') : ''))));
}

const rowEls = new Map();
function makeRow(d) {
  const r = h('div', { class: 'row cols', 'data-id': d.id });
  r.innerHTML = `<div class="c-name"><span class="ficon"></span><span class="fname"></span></div>
    <div class="c-size"></div>
    <div class="c-progress"><div class="bar"><i></i></div><span class="pct"></span></div>
    <div class="c-speed"></div><div class="c-eta"></div><div class="c-added"></div>`;
  r.addEventListener('mousedown', (e) => onRowClick(e, d.id));
  r.addEventListener('dblclick', () => onRowDouble(d.id));
  r.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!S.selected.has(d.id)) select([d.id]); showCtx(e.clientX, e.clientY); });
  return r;
}
function updateRow(r, d) {
  const fi = $('.ficon', r);
  if (fi.dataset.cat !== d.category) { fi.dataset.cat = d.category; fi.className = 'ficon cat-' + d.category; fi.replaceChildren(icon(d.category)); }
  const name = $('.fname', r);
  if (name.textContent !== d.filename) {
    name.textContent = d.filename;
    name.title = d.filename;
  }
  $('.c-size', r).textContent = fmtSize(d.size);
  const bar = $('.bar', r);
  const p = pct(d);
  bar.className = 'bar' + ({ paused: ' paused', later: ' paused', queued: ' paused', error: ' error', completed: ' done' }[d.status] || '')
    + (d.status === 'downloading' && !d.size ? ' indeterminate' : '');
  $('i', bar).style.width = p + '%';
  const pctEl = $('.pct', r);
  if (d.status === 'downloading' || d.status === 'connecting' || d.status === 'completed' || !d.status.match(/error/)) {
    pctEl.textContent = num(Math.floor(p)) + '%';
  }
  const sp = $('.c-speed', r);
  const busy = d.status === 'downloading' || d.status === 'connecting';
  if (busy) sp.textContent = d.status === 'connecting' ? t('st_connecting') : fmtSpeed(d.speed);
  else sp.replaceChildren(h('span', { class: 'badge b-' + d.status, title: d.error || '' }, t('st_' + d.status)));
  $('.c-eta', r).textContent = d.status === 'downloading' ? fmtEta(d.eta) : '—';
  $('.c-added', r).textContent = fmtDate(d.addedAt);
  r.classList.toggle('sel', S.selected.has(d.id));
}
function renderList() {
  const list = $('#list');
  const vis = visibleItems();
  const ids = new Set(vis.map((d) => d.id));
  for (const [id, el] of rowEls) if (!ids.has(id)) { el.remove(); rowEls.delete(id); }
  let prev = null;
  for (const d of vis) {
    let r = rowEls.get(d.id);
    if (!r) { r = makeRow(d); rowEls.set(d.id, r); }
    updateRow(r, d);
    const want = prev ? prev.nextSibling : list.firstChild;
    if (want !== r) list.insertBefore(r, want);
    prev = r;
  }
  $('#empty').hidden = S.items.length > 0;
}

// ---------- selection ----------
function select(ids) { S.selected = new Set(ids); S.anchor = ids[ids.length - 1] || null; renderList(); renderDetails(); renderToolbar(); }
function onRowClick(e, id) {
  if (e.button === 2 && S.selected.has(id)) return;
  if (e.shiftKey && S.anchor) {
    const vis = visibleItems().map((d) => d.id);
    const [a, b] = [vis.indexOf(S.anchor), vis.indexOf(id)].sort((x, y) => x - y);
    S.selected = new Set(vis.slice(a, b + 1));
  } else if (e.ctrlKey || e.metaKey) {
    S.selected.has(id) ? S.selected.delete(id) : S.selected.add(id);
    S.anchor = id;
  } else { S.selected = new Set([id]); S.anchor = id; }
  renderList(); renderDetails(); renderToolbar();
}
function onRowDouble(id) {
  const d = S.items.find((x) => x.id === id);
  if (!d) return;
  if (d.status === 'completed') api.open(id);
  else if (['paused', 'error', 'later', 'queued'].includes(d.status)) api.action('resume', [id]);
}
const selectedItems = () => S.items.filter((d) => S.selected.has(d.id));

// ---------- details ----------
const speedHistory = new Map();
function makeSpeedGraph(id) {
  const hist = speedHistory.get(id) || [];
  if (hist.length < 2) return null;
  const w = 260, ht = 38;
  const max = Math.max(1, ...hist);
  const pts = hist.map((v, i) => `${((i / (hist.length - 1)) * w).toFixed(1)},${(ht - 3 - ((v / max) * (ht - 6))).toFixed(1)}`).join(' ');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${ht}`);
  svg.style.cssText = 'width:100%;height:38px;margin-top:8px;border-radius:7px;background:var(--panel-2);border:1px solid var(--line)';
  const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  poly.setAttribute('fill', 'none');
  poly.setAttribute('stroke', 'var(--brand)');
  poly.setAttribute('stroke-width', '2');
  poly.setAttribute('points', pts);
  svg.append(poly);
  return svg;
}

function renderDetails() {
  const box = $('#details');
  const sel = selectedItems();
  if (sel.length !== 1) { box.hidden = true; return; }
  const d = sel[0];
  box.hidden = false;
  const kv = (k, v) => [h('dt', {}, k), h('dd', { title: v }, v)];
  const segBar = h('div', { class: 'segments' });
  if (d.size && d.segments.length) {
    for (const [start, end, pos] of d.segments) {
      const done = Math.max(0, Math.min(pos, end + 1) - start);
      const left = (start / d.size) * 100;
      segBar.append(h('i', { class: d.status === 'downloading' ? 'live' : '', style: `left:${left}%;width:${(done / d.size) * 100}%` }));
      if (start > 0) segBar.append(h('b', { style: `left:${left}%` }));
    }
  } else if (d.status === 'completed') segBar.append(h('i', { style: 'left:0;width:100%' }));
  box.replaceChildren(
    h('button', { type: 'button', class: 'icon-btn details-close', title: t('close'), onclick: () => select([]) }, icon('x')),
    h('div', {},
      h('h4', {}, t('details')),
      h('dl', { class: 'kv' },
        kv(t('link'), d.url), kv(t('saveTo'), d.dir + (S.settings.platform === 'win32' || d.dir.includes('\\') ? '\\' : '/') + d.filename),
        kv(t('colStatus'), t('st_' + d.status) + (d.error ? ` — ${d.error}` : '')),
        kv(t('resumable'), d.size == null && d.status !== 'completed' ? '—' : d.resumable ? t('yes') : t('no')),
        kv(t('connections'), d.status === 'downloading' ? `${num(d.liveConnections)} / ${num(d.connections)}` : num(d.connections)))),
    h('div', {},
      h('h4', {}, t('segmentsTitle')),
      segBar,
      h('div', { class: 'seg-legend' },
        h('span', {}, `${t('downloaded')}: ${fmtSize(d.downloaded)} ${t('of')} ${fmtSize(d.size)}`),
        h('span', {}, num(Math.floor(pct(d))) + '%')),
      h('div', { class: 'big-stats' },
        h('div', {}, h('span', {}, t('colSpeed')), h('strong', {}, d.status === 'downloading' ? fmtSpeed(d.speed) : '—')),
        h('div', {}, h('span', {}, t('colEta')), h('strong', {}, d.status === 'downloading' ? fmtEta(d.eta) : '—')),
        h('div', {}, h('span', {}, t('colSize')), h('strong', {}, fmtSize(d.size)))),
      d.status === 'downloading' ? makeSpeedGraph(d.id) : null,
      d.status === 'completed' ? makeHashBar(d) : null),
  );
}
function makeHashBar(d) {
  const algo = h('select', { class: 'ytm-format', style: 'height:30px;font-size:12px' }, h('option', { value: 'sha256' }, 'SHA256'), h('option', { value: 'md5' }, 'MD5'));
  const exp = h('input', { placeholder: t('hashPh'), style: 'flex:1;min-width:0;height:30px;padding:0 8px;border-radius:7px;border:1px solid var(--line-strong);background:var(--panel-2);font-size:12px' });
  const out = h('span', { style: 'font-size:12px;color:var(--text-2);word-break:break-all;user-select:text' });
  const btn = h('button', {
    type: 'button',
    class: 'btn sm',
    onclick: async () => {
      btn.disabled = true;
      out.textContent = '…';
      const r = await api.hashFile({ id: d.id, algo: algo.value });
      btn.disabled = false;
      if (!r.ok) { out.textContent = r.error; return; }
      const want = exp.value.trim().toLowerCase();
      out.textContent = want ? `${r.hash} (${want === r.hash ? t('hashMatch') : t('hashMismatch')})` : r.hash;
      out.style.color = want ? (want === r.hash ? 'var(--ok)' : 'var(--err)') : 'var(--text-2)';
    },
  }, t('hashVerify'));
  return h('div', { style: 'margin-top:10px;display:flex;flex-direction:column;gap:6px' },
    h('div', { class: 'hrow' }, algo, exp, btn), out);
}

// ---------- toolbar & status ----------
function renderToolbar() {
  const sel = selectedItems();
  $('#btn-resume').disabled = !sel.some((d) => ['paused', 'error', 'later', 'queued'].includes(d.status));
  $('#btn-pause').disabled = !sel.some((d) => ['downloading', 'connecting', 'queued', 'later'].includes(d.status));
  $('#btn-remove').disabled = !sel.length;
  $('#btn-pauseall').disabled = !S.items.some((d) => ['downloading', 'connecting', 'queued'].includes(d.status));
  const queueRunning = S.items.some((d) => d.status === 'queued');
  const qb = $('#btn-queue');
  qb.dataset.mode = queueRunning ? 'stop' : 'start';
  $('span', qb).textContent = t(queueRunning ? 'stopQueue' : 'startQueue');
  $('use', qb).setAttribute('href', queueRunning ? '#i-stop' : '#i-queue');
  qb.disabled = !queueRunning && !S.items.some((d) => d.status === 'later');
}
function renderStatus() {
  const lim = S.settings.speedLimitKB > 0 ? fmtSpeed(S.settings.speedLimitKB * 1024) : t('noLimit');
  const sel = S.selected.size;
  $('#statusbar').replaceChildren(...[
    h('span', { class: 'st' }, icon('all'), `${t('totalSpeed')}: ${S.totalSpeed > 0 ? fmtSpeed(S.totalSpeed) : '—'}`),
    h('span', { class: 'st' }, icon('active'), `${t('activeDownloads')}: ${num(S.active)}`),
    h('span', { class: 'st' }, icon('bolt'), `${t('limit')}: ${lim}`),
    h('span', { class: 'grow' }, sel > 1 ? `${num(sel)}${t('selected')}` : ''),
    S.update ? h('a', { onclick: () => api.openExternal(S.update.url) }, `${t('updateAvail')}: v${S.update.version}`) : null,
    h('button', { type: 'button', class: 'btn sm', style: 'height:22px;padding:0 8px;font-size:11.5px', onclick: () => api.toggleWidget() }, 'Widget'),
    h('span', {}, `v${S.version}`),
  ].filter(Boolean));
}
function renderAll() { applyI18n(); renderSidebar(); renderHead(); renderList(); renderDetails(); renderToolbar(); renderStatus(); syncYtmPane(); }

// ---------- actions ----------
async function removeSelected(withFile = false) {
  const ids = [...S.selected];
  if (!ids.length) return;
  if (!window.confirm(withFile ? t('confirmRemoveFile') : t('confirmRemove'))) return;
  await api.action('remove', ids, { deleteFile: withFile });
  S.selected.clear();
}
$('#btn-add').onclick = () => openAdd();
$('#btn-folder').onclick = () => openFolder();
$('#btn-bulk').onclick = () => openBulk();
$('#empty-add').onclick = () => openAdd();
$('#btn-resume').onclick = () => api.action('resume', [...S.selected]);
$('#btn-pause').onclick = () => api.action('pause', [...S.selected]);
$('#btn-pauseall').onclick = () => api.action('pauseAll');
$('#btn-remove').onclick = () => removeSelected(false);
$('#btn-queue').onclick = (e) => api.action(e.currentTarget.dataset.mode === 'stop' ? 'stopQueue' : 'startQueue');
$('#btn-schedule').onclick = () => openSettings('schedule');
$('#btn-settings').onclick = () => openSettings('general');
$('#btn-lang').onclick = () => saveSettings({ lang: S.settings.lang === 'bn' ? 'en' : 'bn' });
$('#btn-theme').onclick = () => {
  const cur = document.documentElement.dataset.theme;
  saveSettings({ theme: cur === 'dark' ? 'light' : 'dark' });
};
$('#search').oninput = (e) => { S.search = e.target.value; renderList(); };

async function saveSettings(patch) {
  const r = await api.saveSettings(patch);
  S.settings = { ...r.settings, platform: S.settings.platform };
  applyTheme();
  renderAll();
  return r;
}

// ---------- context menu ----------
function showCtx(x, y) {
  const sel = selectedItems();
  const one = sel.length === 1 ? sel[0] : null;
  const ctx = $('#ctx');
  const item = (ic, label, fn, cls = '') => h('button', { class: cls, onclick: () => { hideCtx(); fn(); } }, icon(ic), label);
  const ids = sel.map((d) => d.id);
  const kids = [];
  if (one && one.status === 'completed') kids.push(item('other', t('open'), () => api.open(one.id)));
  if (one && one.status === 'completed' && one.category === 'video') kids.push(item('audio', t('convertMp3'), async () => {
    const r = await api.convertMp3({ id: one.id });
    toast(r.ok ? `${t('mp3Done')}: ${r.outName}` : r.error);
  }));
  if (one) kids.push(item('folder', t('openFolder'), () => api.open(one.id, true)));
  if (sel.some((d) => ['paused', 'error', 'later', 'queued'].includes(d.status))) kids.push(item('play', t('resume'), () => api.action('resume', ids)));
  if (sel.some((d) => ['downloading', 'connecting', 'queued', 'later'].includes(d.status))) kids.push(item('pause', t('pause'), () => api.action('pause', ids)));
  if (one && one.status !== 'completed' && !['downloading', 'connecting'].includes(one.status)) kids.push(item('link', t('refreshUrl'), () => openRefreshUrl(one)));
  kids.push(item('unfinished', t('restart'), () => api.action('restart', ids)));
  if (one) kids.push(item('link', t('copyLink'), () => api.copy(one.url)));
  kids.push(h('hr'));
  kids.push(item('trash', t('remove'), () => removeSelected(false), 'danger'));
  if (sel.some((d) => d.status === 'completed')) kids.push(item('trash', t('removeWithFile'), () => removeSelected(true), 'danger'));
  ctx.replaceChildren(...kids);
  ctx.hidden = false;
  const r = ctx.getBoundingClientRect();
  ctx.style.left = Math.min(x, window.innerWidth - r.width - 6) + 'px';
  ctx.style.top = Math.min(y, window.innerHeight - r.height - 6) + 'px';
}
function hideCtx() { $('#ctx').hidden = true; }
document.addEventListener('mousedown', (e) => { if (!e.target.closest('#ctx')) hideCtx(); });
$('#list').addEventListener('mousedown', (e) => { if (e.target === $('#list')) select([]); });

// ---------- keyboard ----------
document.addEventListener('keydown', (e) => {
  const inField = e.target.closest('input, select, textarea');
  if (e.key === 'Escape') { hideCtx(); closeModals(); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); openAdd(); return; }
  if (inField || !$('#add-modal').hidden || !$('#settings-modal').hidden || !$('#folder-modal').hidden) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); select(visibleItems().map((d) => d.id)); }
  if (e.key === 'Delete') removeSelected(e.shiftKey);
  if (e.key === 'Enter' && S.selected.size === 1) onRowDouble([...S.selected][0]);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const vis = visibleItems().map((d) => d.id);
    const i = vis.indexOf(S.anchor);
    const n = vis[Math.max(0, Math.min(vis.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (n) { select([n]); rowEls.get(n)?.scrollIntoView({ block: 'nearest' }); }
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
    navigator.clipboard?.readText?.().then((txt) => { if (/^(https?|ftp):\/\//.test(txt.trim())) openAdd({ url: txt.trim() }); }).catch(() => {});
  }
});

// ---------- drag & drop ----------
let dragDepth = 0;
const hasLink = (e) => [...e.dataTransfer.types].some((x) => x === 'text/uri-list' || x === 'text/plain');
document.addEventListener('dragenter', (e) => { if (hasLink(e)) { dragDepth++; $('#drop').hidden = false; } });
document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#drop').hidden = true; } });
document.addEventListener('dragover', (e) => { if (hasLink(e)) e.preventDefault(); });
document.addEventListener('drop', (e) => {
  e.preventDefault(); dragDepth = 0; $('#drop').hidden = true;
  const url = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '').split('\n')[0].trim();
  if (/^(https?|ftp):\/\//i.test(url)) { url.endsWith('/') ? openFolder({ url }) : openAdd({ url }); }
});

// ---------- modals ----------
function closeModals() {
  $$('.modal-back').forEach((m) => { m.hidden = true; });
  if (S.filter === 'ytm' || S.filter === 'yt') syncYtmBounds();
}
$$('[data-close]').forEach((b) => { b.onclick = closeModals; });
$$('.modal-back').forEach((m) => m.addEventListener('mousedown', (e) => { if (e.target === m) closeModals(); }));

// Add dialog
const add = { probeSeq: 0, extra: {}, nameTouched: false, dirTouched: false, size: null, mime: null, dupConfirmed: false };
function openAdd(o = {}) {
  closeModals();
  api.ytmHide();
  Object.assign(add, { extra: { referrer: o.referrer, cookies: o.cookies, userAgent: o.userAgent }, nameTouched: false, dirTouched: false, size: null, mime: null, dupConfirmed: false });
  $('#add-url').value = o.url || '';
  $('#add-name').value = o.filename || '';
  $('#add-dir').value = S.settings.downloadDir;
  $('#add-conn').value = S.settings.connections;
  $('#add-conn-out').textContent = num(S.settings.connections);
  $('#probe-card').hidden = true;
  const src = $('#add-source');
  src.hidden = !(o.fromBrowser || o.fromClipboard);
  src.textContent = o.fromBrowser ? t('fromBrowser') : o.fromClipboard ? t('fromClipboard') : '';
  $('#add-modal').hidden = false;
  if (o.url) runProbe(o.filename);
  setTimeout(() => (o.url ? $('#add-now') : $('#add-url')).focus(), 30);
}
let probeTimer = null;
$('#add-url').addEventListener('input', () => { clearTimeout(probeTimer); probeTimer = setTimeout(() => runProbe(), 450); });
$('#add-name').addEventListener('input', async () => {
  add.nameTouched = true;
  if (!add.dirTouched) $('#add-dir').value = await api.dirFor($('#add-name').value);
});
$('#add-dir').addEventListener('input', () => { add.dirTouched = true; });
$('#add-conn').addEventListener('input', (e) => { $('#add-conn-out').textContent = num(e.target.value); });
$('#add-browse').onclick = async () => { const d = await api.chooseDir($('#add-dir').value); if (d) { $('#add-dir').value = d; add.dirTouched = true; } };

function setProbeCard(cat, meta, resumeText, cls) {
  const ic = $('#probe-icon');
  ic.className = 'ficon cat-' + cat;
  ic.replaceChildren(icon(cat));
  $('#probe-meta').textContent = meta;
  const r = $('#probe-resume');
  r.textContent = resumeText;
  r.className = 'probe-resume ' + cls;
  $('#probe-card').hidden = false;
}
async function runProbe(presetName) {
  const url = $('#add-url').value.trim();
  if (!/^(https?|ftp):\/\/\S+$/i.test(url)) { $('#probe-card').hidden = true; return; }
  const seq = ++add.probeSeq;
  setProbeCard('other', t('checking'), url, '');
  const r = await api.probe({ url, ...add.extra });
  if (seq !== add.probeSeq) return;
  if (!r.ok) { setProbeCard('other', t('probeFail'), r.error, 'err'); return; }
  add.size = r.size; add.mime = r.mime;
  if (!add.nameTouched) $('#add-name').value = presetName || r.filename;
  if (!add.dirTouched) $('#add-dir').value = await api.dirFor($('#add-name').value);
  setProbeCard(r.category, `${t(r.category)} · ${r.size != null ? fmtSize(r.size) : t('unknownSize')}`,
    r.resumable ? t('resumeYes') : t('resumeNo'), r.resumable ? 'ok' : 'warn');
}
async function submitAdd(start) {
  const form = $('#add-form');
  if (!form.reportValidity()) return;
  const payload = {
    url: $('#add-url').value.trim(), filename: $('#add-name').value.trim(), dir: $('#add-dir').value.trim(),
    connections: Number($('#add-conn').value), start, size: add.size, mime: add.mime, ...add.extra,
  };
  if (!add.dupConfirmed) {
    const dup = await api.findDuplicate(payload);
    if (dup) {
      add.dupConfirmed = true;
      const src = $('#add-source');
      src.textContent = `${t('dupWarn')} (${dup.filename})`;
      src.hidden = false;
      return;
    }
  }
  const r = await api.add(payload);
  if (r.ok) closeModals(); else toast(r.error);
}
let refreshTargetId = null;
function openRefreshUrl(d) {
  closeModals();
  api.ytmHide();
  refreshTargetId = d.id;
  $('#refresh-url').value = d.url || '';
  $('#refresh-modal').hidden = false;
  setTimeout(() => $('#refresh-url').focus(), 30);
}
$('#refresh-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!refreshTargetId) return;
  const r = await api.refreshUrl({ id: refreshTargetId, url: $('#refresh-url').value.trim() });
  if (r.ok) closeModals(); else toast(r.error);
});

function openBulk() {
  closeModals();
  api.ytmHide();
  $('#bulk-urls').value = '';
  $('#bulk-dir').value = S.settings.downloadDir;
  $('#bulk-modal').hidden = false;
  setTimeout(() => $('#bulk-urls').focus(), 30);
}
$('#bulk-file').addEventListener('change', async (e) => {
  const f = e.target.files?.[0];
  if (f) $('#bulk-urls').value = await f.text();
  e.target.value = '';
});
$('#bulk-browse').onclick = async () => { const d = await api.chooseDir($('#bulk-dir').value); if (d) $('#bulk-dir').value = d; };
async function submitBulk(start) {
  const lines = $('#bulk-urls').value.split(/\r?\n/).map((s) => s.trim()).filter((s) => /^(https?|ftp):\/\/\S+$/i.test(s));
  if (!lines.length) { $('#bulk-urls').reportValidity(); return; }
  const files = lines.map((u) => {
    let name = 'download';
    try { name = decodeURIComponent(new URL(u).pathname.split('/').pop()) || 'download'; } catch { /* keep */ }
    return { url: u, name };
  });
  const r = await api.addMany({ files, dir: $('#bulk-dir').value.trim(), keepFolders: false, start });
  if (r.ok) { closeModals(); toast(`${num(r.added)}${t('addedN')}`); }
}
$('#bulk-form').addEventListener('submit', (e) => { e.preventDefault(); submitBulk(true); });
$('#bulk-later').onclick = () => submitBulk(false);
$('#add-form').addEventListener('submit', (e) => { e.preventDefault(); submitAdd(true); });
$('#add-later').onclick = () => submitAdd(false);


// Folder download dialog
const fold = { files: [], chosen: new Set(), seq: 0, root: '' };
function openFolder(o = {}) {
  closeModals();
  api.ytmHide();
  Object.assign(fold, { files: [], chosen: new Set(), root: '' });
  $('#folder-url').value = o.url || '';
  $('#folder-status').textContent = '';
  $('#folder-status').className = 'folder-status';
  $('#folder-filter').value = '';
  $('#folder-list').replaceChildren();
  $('#folder-tools').hidden = true;
  $('#folder-dest').hidden = true;
  updateFolderCount();
  $('#folder-modal').hidden = false;
  setTimeout(() => $('#folder-url').focus(), 30);
  if (o.url) findFolderFiles();
}
async function findFolderFiles() {
  const url = $('#folder-url').value.trim();
  if (!/^(https?|ftp):\/\/\S+$/i.test(url)) { $('#folder-url').reportValidity(); return; }
  const seq = ++fold.seq;
  const st = $('#folder-status');
  st.className = 'folder-status';
  st.textContent = t('listing');
  $('#folder-find').disabled = true;
  const r = await api.listFolder({ url, recursive: $('#folder-recursive').checked });
  $('#folder-find').disabled = false;
  if (seq !== fold.seq) return;
  if (!r.ok) { st.className = 'folder-status err'; st.textContent = `${t('listFail')}: ${r.error}`; return; }
  fold.files = r.files;
  fold.chosen = new Set(r.files.map((f) => f.url));
  fold.root = r.root;
  $('#folder-dir').value = r.dir;
  st.textContent = r.files.length ? `${num(r.files.length)}${t('filesFound')} ${r.truncated ? t('truncated') : ''}` : t('noFiles');
  $('#folder-tools').hidden = !r.files.length;
  $('#folder-dest').hidden = !r.files.length;
  $('#folder-keep').closest('label').hidden = !r.files.some((f) => f.rel);
  renderFolderList();
}
function folderVisible() {
  const q = $('#folder-filter').value.trim().toLowerCase();
  if (!q) return fold.files;
  const words = q.split(/\s+/);
  return fold.files.filter((f) => { const hay = `${f.rel}/${f.name} ${t(f.category)}`.toLowerCase(); return words.every((w) => hay.includes(w)); });
}
function renderFolderList() {
  const vis = folderVisible();
  const rows = vis.slice(0, 1500).map((f) => {
    const cb = h('input', { type: 'checkbox', checked: fold.chosen.has(f.url), tabindex: -1 });
    const row = h('label', { class: 'fl-row' }, cb,
      h('span', { class: 'ficon cat-' + f.category }, icon(f.category)),
      h('span', { class: 'fl-name', title: f.url }, f.name, f.rel ? h('small', {}, f.rel) : null),
      h('span', { class: 'fl-size' }, f.size ? fmtSize(f.size) : ''));
    cb.addEventListener('change', () => { cb.checked ? fold.chosen.add(f.url) : fold.chosen.delete(f.url); updateFolderCount(); });
    return row;
  });
  $('#folder-list').replaceChildren(...rows);
  $('#folder-all').checked = vis.length > 0 && vis.every((f) => fold.chosen.has(f.url));
  updateFolderCount();
}
function updateFolderCount() {
  const chosen = fold.files.filter((f) => fold.chosen.has(f.url));
  const total = chosen.reduce((a, f) => a + (f.size || 0), 0);
  $('#folder-count').textContent = fold.files.length ? `${num(chosen.length)}${t('filesChosen')}${total ? ' · ' + fmtSize(total) : ''}` : '';
  $('#folder-now').disabled = $('#folder-later').disabled = !chosen.length;
}
$('#folder-find').onclick = findFolderFiles;
$('#folder-url').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); findFolderFiles(); } });
$('#folder-recursive').addEventListener('change', () => { if (fold.files.length || $('#folder-url').value) findFolderFiles(); });
$('#folder-filter').addEventListener('input', renderFolderList);
$('#folder-all').addEventListener('change', (e) => {
  for (const f of folderVisible()) e.target.checked ? fold.chosen.add(f.url) : fold.chosen.delete(f.url);
  renderFolderList();
});
$('#folder-browse').onclick = async () => { const d = await api.chooseDir($('#folder-dir').value); if (d) $('#folder-dir').value = d; };
async function submitFolder(start) {
  const files = fold.files.filter((f) => fold.chosen.has(f.url));
  if (!files.length || !$('#folder-dir').value.trim()) return;
  const r = await api.addMany({ files, dir: $('#folder-dir').value.trim(), keepFolders: $('#folder-keep').checked, start, connections: S.settings.connections });
  closeModals();
  toast(`${num(r.added)}${t('addedN')}`);
}
$('#folder-form').addEventListener('submit', (e) => { e.preventDefault(); submitFolder(true); });
$('#folder-later').onclick = () => submitFolder(false);

// Settings dialog
const PANES = [['general', 'sGeneral', 'gear'], ['connection', 'sConnection', 'bolt'], ['browser', 'sBrowser', 'globe'], ['schedule', 'sSchedule', 'clock'], ['about', 'sAbout', 'other']];
let draft = null;
function openSettings(pane = 'general') {
  closeModals();
  api.ytmHide();
  draft = JSON.parse(JSON.stringify(S.settings));
  $('#saved-msg').textContent = '';
  $('#settings-nav').replaceChildren(...PANES.map(([k, label, ic]) => h('button', {
    class: 'side-item' + (k === pane ? ' on' : ''), 'data-pane': k,
    onclick: () => openSettingsPane(k),
  }, icon(ic), h('span', {}, t(label)))));
  openSettingsPane(pane);
  $('#settings-modal').hidden = false;
}
function openSettingsPane(pane) {
  $$('#settings-nav .side-item').forEach((b) => b.classList.toggle('on', b.dataset.pane === pane));
  const check = (key, label, obj = draft) => h('label', { class: 'check' },
    h('input', { type: 'checkbox', checked: !!obj[key], onchange: (e) => { obj[key] = e.target.checked; } }), h('span', {}, label));
  const select = (label, value, opts, onchange) => h('label', { class: 'field' }, h('span', {}, label),
    h('select', { onchange: (e) => onchange(e.target.value) }, ...opts.map(([v, l]) => h('option', { value: v, selected: v === value }, l))));
  const numberField = (label, key, min, max) => h('label', { class: 'field' }, h('span', {}, label),
    h('input', { type: 'number', min, max, value: draft[key], oninput: (e) => { draft[key] = Number(e.target.value); } }));
  let body;
  if (pane === 'general') {
    const dirInput = h('input', { value: draft.downloadDir, oninput: (e) => { draft.downloadDir = e.target.value; } });
    body = [
      h('div', { class: 'two' },
        select(t('language'), draft.lang, [['bn', 'বাংলা'], ['en', 'English']], (v) => { draft.lang = v; }),
        select(t('theme'), draft.theme, [['system', t('themeSystem')], ['light', t('themeLight')], ['dark', t('themeDark')]], (v) => { draft.theme = v; })),
      h('label', { class: 'field' }, h('span', {}, t('defaultFolder')),
        h('div', { class: 'hrow' }, dirInput, h('button', { type: 'button', class: 'btn', onclick: async () => { const d = await api.chooseDir(draft.downloadDir); if (d) { draft.downloadDir = d; dirInput.value = d; } } }, icon('folder'), t('browse')))),
      check('perCategoryFolders', t('perCategory')), check('clipboard', t('clipboardWatch')), check('closeToTray', t('closeToTray')),
      check('launchOnStartup', t('launchOnStartup')), check('notify', t('notifyDone')), check('preventSleep', t('preventSleep')),
    ];
  } else if (pane === 'connection') {
    const out = h('output', {}, num(draft.connections));
    body = [
      h('label', { class: 'field' }, h('span', {}, t('connPerFile')),
        h('div', { class: 'range-row' }, h('input', { type: 'range', min: 1, max: 32, value: draft.connections, oninput: (e) => { draft.connections = Number(e.target.value); out.textContent = num(e.target.value); } }), out)),
      h('div', { class: 'two' }, numberField(t('maxActive'), 'maxActive', 1, 20), numberField(t('speedLimit'), 'speedLimitKB', 0, 1e7)),
      h('label', { class: 'field' }, h('span', {}, t('proxyLabel')),
        h('input', { value: draft.proxyUrl || '', placeholder: 'http://127.0.0.1:8080', oninput: (e) => { draft.proxyUrl = e.target.value; } })),
      check('insecureTLS', t('insecureTLS')),
    ];
  } else if (pane === 'browser') {
    body = [
      check('browserIntegration', t('browserIntegration')),
      h('h5', { style: 'margin-top:16px' }, t('extSteps')),
      h('ol', { class: 'ext-steps' }, h('li', {}, t('extStep1')), h('li', {}, t('extStep2')), h('li', {}, t('extStep3'))),
      h('div', { class: 'code' }, S.extensionDir),
      h('button', { type: 'button', class: 'btn', onclick: () => api.openPath(S.extensionDir) }, icon('folder'), t('openExtFolder')),
    ];
  } else if (pane === 'schedule') {
    const sc = draft.schedule;
    body = [
      check('enabled', t('schedEnable'), sc),
      h('div', { class: 'two', style: 'margin-top:12px' },
        h('label', { class: 'field' }, h('span', {}, t('schedStart')), h('input', { type: 'time', value: sc.time, oninput: (e) => { sc.time = e.target.value; } })),
        h('label', { class: 'field' }, h('span', {}, t('schedStop')), h('input', { type: 'time', value: sc.stopTime, oninput: (e) => { sc.stopTime = e.target.value; } }))),
      select(t('afterDone'), sc.afterDone, [['none', t('adNone')], ['quit', t('adQuit')], ['sleep', t('adSleep')], ['shutdown', t('adShutdown')]], (v) => { sc.afterDone = v; }),
    ];
  } else {
    const status = h('span', { style: 'margin-left:10px;color:var(--text-2)' });
    body = [h('div', { class: 'about' }, h('img', { src: '../build/icon.png', alt: '' }),
      h('div', {},
        h('h5', {}, `${t('appName')} — Srot`),
        h('div', { style: 'color:var(--text-3)' }, `${t('version')} ${num(S.version)}`),
        h('p', {}, t('aboutText')),
        h('button', { type: 'button', class: 'btn', onclick: async () => {
          status.textContent = '…';
          const u = await api.checkUpdate();
          status.textContent = u ? `${t('updateAvail')}: v${u.version}` : t('upToDate');
          if (u) { S.update = u; renderStatus(); }
        } }, t('checkUpdate')), status,
        h('div', { style: 'margin-top:12px' }, h('button', { type: 'button', class: 'btn ghost', onclick: () => api.openExternal('https://github.com/riaz9191/srot') }, icon('globe'), 'github.com/riaz9191/srot'))))];
  }
  $('#settings-panes').replaceChildren(h('div', { class: 'pane' }, h('h5', {}, t(PANES.find((p) => p[0] === pane)[1])), ...body));
}
$('#settings-save').onclick = async () => {
  const r = await saveSettings(draft);
  draft = JSON.parse(JSON.stringify(S.settings));
  $('#saved-msg').textContent = '✓ ' + t('saved');
  const pane = $('#settings-nav .side-item.on')?.dataset.pane;
  openSettings(pane);
  $('#saved-msg').textContent = '✓ ' + t('saved') + (r.restartNeeded ? ' (restart)' : '');
};

let toastTimer = null;
function toast(msg, actionLabel, fn) {
  const el = $('#toast');
  el.replaceChildren(h('span', {}, msg), actionLabel ? h('button', { onclick: () => { el.hidden = true; fn(); } }, actionLabel) : null);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 6000);
}

// ---------- YouTube & YouTube Music ----------
const WEB_FORMATS = {
  ytm: [['m4a', 'M4A (Audio)'], ['mp3', 'MP3 (ffmpeg)'], ['opus', 'OPUS']],
  yt: [['mp4', 'MP4 (Best Video)'], ['mp4-720', 'MP4 (720p)'], ['m4a', 'M4A (Audio)'], ['mp3', 'MP3 (ffmpeg)']],
};
let ytmCurrent = { mode: 'ytm', url: '', title: 'YouTube Music', canGoBack: false, canGoForward: false };
let lastWebMode = null;
const isWebFilter = () => S.filter === 'ytm' || S.filter === 'yt';

function updateYtmState(st) {
  if (!st) return;
  ytmCurrent = st;
  $('#ytm-title').textContent = st.title || (st.mode === 'yt' ? 'YouTube' : 'YouTube Music');
  $('#ytm-title').title = st.url || '';
  $('#ytm-back').disabled = !st.canGoBack;
  $('#ytm-fwd').disabled = !st.canGoForward;
}
function syncWebControls() {
  const mode = isWebFilter() ? S.filter : 'ytm';
  if (lastWebMode !== mode) {
    lastWebMode = mode;
    const sel = $('#ytm-format');
    sel.replaceChildren(...WEB_FORMATS[mode].map(([v, label]) => h('option', { value: v }, label)));
  }
  $('#ytm-dl span').textContent = t(mode === 'yt' ? 'ytDownload' : 'ytmDownload');
}
async function syncYtmBounds() {
  if (!isWebFilter() || $$('.modal-back').some((m) => !m.hidden)) return;
  const host = $('#ytm-host');
  const r = host.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return;
  const st = await api.ytmShow({ mode: S.filter, x: r.left, y: r.top, width: r.width, height: r.height });
  updateYtmState(st);
}
function syncYtmPane() {
  const active = isWebFilter();
  const libActive = S.filter === 'library';
  const anaActive = S.filter === 'analytics';
  const grabActive = S.filter === 'grabber';
  const custom = active || libActive || anaActive || grabActive;
  $('#ytm-pane').hidden = !active;
  $('#library-pane').hidden = !libActive;
  $('#analytics-pane').hidden = !anaActive;
  $('#grabber-pane').hidden = !grabActive;
  $('#list-head').hidden = custom;
  $('#list').hidden = custom;
  if (custom) {
    $('#empty').hidden = true;
    $('#details').hidden = true;
  }
  if (active) {
    syncWebControls();
    requestAnimationFrame(() => syncYtmBounds());
  } else {
    api.ytmHide();
  }
  if (libActive) renderLibrary();
  if (anaActive) renderAnalytics();
  if (grabActive) renderGrabber();
}
$('#ytm-back').onclick = () => api.ytmNav({ mode: S.filter, action: 'back' });
$('#ytm-fwd').onclick = () => api.ytmNav({ mode: S.filter, action: 'forward' });
$('#ytm-reload').onclick = () => api.ytmNav({ mode: S.filter, action: 'reload' });
$('#ytm-home').onclick = () => api.ytmNav({ mode: S.filter, action: 'home' });
$('#ytm-dl').onclick = async () => {
  const url = ytmCurrent.url || '';
  if (!/[?&](v|list)=/i.test(url) && !/youtu\.be\/|\/shorts\//i.test(url)) {
    toast(t('ytmNeedTrack'));
    return;
  }
  const format = $('#ytm-format').value;
  if (/[?&]list=/i.test(url) && !/[?&]v=/i.test(url)) {
    toast(t('listing'));
    const pl = await api.ytmPlaylist({ url });
    if (!pl.ok) { toast(pl.error || 'Error'); return; }
    if (!pl.entries.length) { toast(t('noFiles')); return; }
    if (!window.confirm(t('plAsk').replace('{n}', num(pl.entries.length)))) return;
    const r = await api.ytmDownloadMany({ entries: pl.entries, format });
    if (r.ok) toast(`${num(r.added)}${t('addedN')}`);
    return;
  }
  const r = await api.ytmDownload({ mode: S.filter, url, title: ytmCurrent.title, format });
  if (r.ok) toast(t('ytmAdded'));
  else toast(r.error || 'Error');
};
new ResizeObserver(() => syncYtmBounds()).observe($('#ytm-host'));
window.addEventListener('resize', () => syncYtmBounds());

// ---------- Offline Media Library ----------
function renderLibrary() {
  const media = S.items.filter((d) => d.status === 'completed' && (d.category === 'video' || d.category === 'audio'));
  const box = $('#lib-list');
  if (!media.length) { box.replaceChildren(h('div', { class: 'bdix-empty' }, t('libEmpty'))); return; }
  box.replaceChildren(...media.map((d) => {
    const full = d.dir.replace(/\\/g, '/') + '/' + d.filename;
    const src = 'file:///' + full.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
    return h('div', { class: 'bdix-row' },
      h('span', { class: 'ficon cat-' + d.category }, icon(d.category)),
      h('span', { class: 'name', title: d.filename }, d.filename),
      h('span', { class: 'meta' }, fmtSize(d.size)),
      h('button', {
        type: 'button',
        class: 'btn primary sm',
        onclick: () => {
          $('#lib-player-title').textContent = d.filename;
          $('#lib-video').src = src;
          $('#lib-player').hidden = false;
        },
      }, '▶'),
      h('button', { type: 'button', class: 'btn sm', onclick: () => api.open(d.id, true) }, icon('folder')));
  }));
}
$('#lib-player-close').onclick = () => {
  const v = $('#lib-video');
  v.pause(); v.removeAttribute('src'); v.load();
  $('#lib-player').hidden = true;
};

// ---------- Analytics Dashboard ----------
function renderAnalytics() {
  const done = S.items.filter((d) => d.status === 'completed');
  const totalBytes = S.items.reduce((s, d) => s + (d.downloaded || 0), 0);
  const activeCount = S.items.filter((d) => ['downloading', 'connecting'].includes(d.status)).length;
  const queuedCount = S.items.filter((d) => ['queued', 'later'].includes(d.status)).length;
  const maxCat = Math.max(1, ...CATS.map((c) => S.items.filter((d) => d.category === c).reduce((s, d) => s + (d.downloaded || 0), 0)));

  $('#analytics-body').replaceChildren(
    h('div', { class: 'stat-grid' },
      h('div', { class: 'stat-card' }, h('span', {}, t('statTotalData')), h('strong', {}, fmtSize(totalBytes))),
      h('div', { class: 'stat-card' }, h('span', {}, t('statCompleted')), h('strong', {}, num(done.length))),
      h('div', { class: 'stat-card' }, h('span', {}, t('statActive')), h('strong', {}, num(activeCount))),
      h('div', { class: 'stat-card' }, h('span', {}, t('statQueued')), h('strong', {}, num(queuedCount))),
    ),
    h('h4', { style: 'margin:0 0 10px' }, t('statByCat')),
    ...CATS.map((c) => {
      const bytes = S.items.filter((d) => d.category === c).reduce((s, d) => s + (d.downloaded || 0), 0);
      const w = Math.round((bytes / maxCat) * 100);
      return h('div', { class: 'cat-bar-row' },
        h('span', {}, t(c)),
        h('div', { class: 'bar' }, h('i', { style: `width:${w}%` })),
        h('span', { style: 'text-align:right;font-size:12.5px;color:var(--text-2)' }, fmtSize(bytes)));
    }),
  );
}

// ---------- Site Grabber ----------
const grab = { files: [], loading: false, error: '' };
function grabFiltered() {
  const cat = $('#grab-cat').value;
  return grab.files.filter((f) => cat === 'all' || f.category === cat);
}
function renderGrabber() {
  const vis = grabFiltered();
  $('#grab-dl-all').disabled = !vis.length;
  const box = $('#grab-list');
  if (grab.loading) { box.replaceChildren(h('div', { class: 'bdix-empty' }, t('listing'))); return; }
  if (grab.error) { box.replaceChildren(h('div', { class: 'bdix-empty', style: 'color:var(--err)' }, grab.error)); return; }
  if (!vis.length) { box.replaceChildren(h('div', { class: 'bdix-empty' }, t('grabEmpty'))); return; }
  box.replaceChildren(...vis.slice(0, 400).map((f) => h('div', { class: 'bdix-row' },
    h('span', { class: 'ficon cat-' + f.category }, icon(f.category)),
    h('span', { class: 'name', title: f.url }, f.name),
    h('button', {
      type: 'button',
      class: 'btn primary sm',
      onclick: async () => {
        const dir = await api.dirFor(f.name);
        const r = await api.add({ url: f.url, filename: f.name, dir, start: true });
        if (r.ok) toast(t('addedN').replace('টি ডাউনলোড যোগ হয়েছে', '') + '1' + t('addedN'));
      },
    }, '↓'))));
}
$('#grab-cat').addEventListener('change', renderGrabber);
$('#grab-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  grab.loading = true; grab.error = ''; renderGrabber();
  const r = await api.grabSite({ url: $('#grab-url').value.trim() });
  grab.loading = false;
  if (!r.ok) { grab.error = r.error || 'Error'; grab.files = []; }
  else grab.files = r.files || [];
  renderGrabber();
});
$('#grab-dl-all').onclick = async () => {
  const vis = grabFiltered();
  if (!vis.length) return;
  const r = await api.addMany({ files: vis, dir: S.settings.downloadDir, keepFolders: false, start: true });
  if (r.ok) toast(`${num(r.added)}${t('addedN')}`);
};

// ---------- boot ----------
(async () => {
  const init = await api.init();
  S.settings = { ...init.settings, platform: init.platform };
  S.version = init.version;
  S.extensionDir = init.extensionDir;
  S.items = init.snapshot.items;
  applyTheme();
  renderAll();
  api.onProgress((p) => {
    S.items = p.items;
    if (!p.live) {
      S.totalSpeed = p.totalSpeed; S.active = p.active;
      for (const d of p.items) {
        if (d.status === 'downloading') {
          const arr = speedHistory.get(d.id) || [];
          arr.push(d.speed || 0);
          if (arr.length > 40) arr.shift();
          speedHistory.set(d.id, arr);
        }
      }
    }
    for (const id of [...S.selected]) if (!S.items.some((d) => d.id === id)) S.selected.delete(id);
    renderSidebar(); renderList(); renderDetails(); renderToolbar(); renderStatus();
  });
  api.onOpenAdd((o) => openAdd(o));
  api.onClipboardUrl(({ url }) => openAdd({ url, fromClipboard: true }));
  api.onUpdate((u) => { S.update = u; renderStatus(); });
  api.onYtmState((st) => updateYtmState(st));

  window.__demo = { openAdd, openFolder, openSettings, select, saveSettings, closeModals, setProbeCard, S };
})();
