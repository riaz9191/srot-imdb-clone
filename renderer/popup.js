'use strict';
/* global window, document, I18N */
const api = window.srot;
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

let settings = { lang: 'bn', theme: 'system', downloadDir: '', connections: 8 };
const L = () => I18N[settings.lang] || I18N.bn;
const t = (k) => L()[k] ?? I18N.en[k] ?? k;
const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
const num = (x) => (settings.lang === 'bn' ? String(x).replace(/\d/g, (d) => BN_DIGITS[d]) : String(x));

function fmtSize(b) {
  if (b == null || isNaN(b)) return '—';
  const u = L().units;
  let i = 0;
  let v = b;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  const s = i === 0 ? String(Math.round(v)) : v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
  return `${num(s)} ${u[i]}`;
}

function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', '#i-' + name);
  s.append(u);
  return s;
}

function applyI18n() {
  document.documentElement.lang = settings.lang;
  $$('[data-t]').forEach((el) => { el.textContent = t(el.dataset.t); });
  $$('[data-tp]').forEach((el) => { el.placeholder = t(el.dataset.tp); });
}

function applyTheme() {
  let th = settings.theme;
  if (th === 'system') th = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = th;
}

const add = { probeSeq: 0, extra: {}, nameTouched: false, dirTouched: false, size: null, mime: null, dupConfirmed: false };
let pendingOpen = null;
let ready = false;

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
  add.size = r.size;
  add.mime = r.mime;
  if (!add.nameTouched) $('#add-name').value = presetName || r.filename;
  if (!add.dirTouched) $('#add-dir').value = await api.dirFor($('#add-name').value);
  setProbeCard(
    r.category,
    `${t(r.category)} · ${r.size != null ? fmtSize(r.size) : t('unknownSize')}`,
    r.resumable ? t('resumeYes') : t('resumeNo'),
    r.resumable ? 'ok' : 'warn'
  );
}

async function populate(o = {}) {
  Object.assign(add, {
    extra: { referrer: o.referrer, cookies: o.cookies, userAgent: o.userAgent },
    nameTouched: false,
    dirTouched: false,
    size: null,
    mime: null,
    dupConfirmed: false,
  });
  $('#add-err').hidden = true;
  $('#add-url').value = o.url || '';
  $('#add-name').value = o.filename || '';
  $('#add-dir').value = o.filename ? await api.dirFor(o.filename) : settings.downloadDir;
  $('#add-conn').value = settings.connections;
  $('#add-conn-out').textContent = num(settings.connections);
  $('#probe-card').hidden = true;
  const src = $('#add-source');
  src.hidden = !(o.fromBrowser || o.fromClipboard);
  src.textContent = o.fromBrowser ? t('fromBrowser') : o.fromClipboard ? t('fromClipboard') : '';
  if (o.url) runProbe(o.filename);
  setTimeout(() => (o.url ? $('#add-now') : $('#add-url')).focus(), 30);
}

async function submitAdd(start) {
  const form = $('#add-form');
  if (!form.reportValidity()) return;
  const errEl = $('#add-err');
  errEl.hidden = true;
  const payload = {
    url: $('#add-url').value.trim(),
    filename: $('#add-name').value.trim(),
    dir: $('#add-dir').value.trim(),
    connections: Number($('#add-conn').value),
    start,
    size: add.size,
    mime: add.mime,
    ...add.extra,
  };
  if (!add.dupConfirmed) {
    const dup = await api.findDuplicate(payload);
    if (dup) {
      add.dupConfirmed = true;
      errEl.textContent = `${t('dupWarn')} (${dup.filename})`;
      errEl.hidden = false;
      return;
    }
  }
  const r = await api.add(payload);
  if (r.ok) window.close();
  else {
    errEl.textContent = r.error || 'Error';
    errEl.hidden = false;
  }
}

let probeTimer = null;
$('#add-url').addEventListener('input', () => { clearTimeout(probeTimer); probeTimer = setTimeout(() => runProbe(), 450); });
$('#add-name').addEventListener('input', async () => {
  add.nameTouched = true;
  if (!add.dirTouched) $('#add-dir').value = await api.dirFor($('#add-name').value);
});
$('#add-dir').addEventListener('input', () => { add.dirTouched = true; });
$('#add-conn').addEventListener('input', (e) => { $('#add-conn-out').textContent = num(e.target.value); });
$('#add-browse').onclick = async () => {
  const d = await api.chooseDir($('#add-dir').value);
  if (d) { $('#add-dir').value = d; add.dirTouched = true; }
};
$('#add-form').addEventListener('submit', (e) => { e.preventDefault(); submitAdd(true); });
$('#add-later').onclick = () => submitAdd(false);
$('#add-cancel').onclick = () => window.close();
$('#open-main').onclick = () => api.showMain();
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.close(); });

api.onOpenAdd((o) => {
  if (ready) populate(o);
  else pendingOpen = o;
});

(async () => {
  const d = await api.init();
  settings = d.settings;
  applyTheme();
  applyI18n();
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (settings.theme === 'system') applyTheme();
  });
  ready = true;
  if (pendingOpen) populate(pendingOpen);
  else populate({});
})();
