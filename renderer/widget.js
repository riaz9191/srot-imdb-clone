'use strict';
/* global window, document */
const api = window.srot;
const pill = document.getElementById('pill');
const speedEl = document.getElementById('speed');
const subEl = document.getElementById('sub');

function fmtSpeed(b) {
  if (!b || b <= 0) return '—';
  const u = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(i ? 1 : 0)} ${u[i]}`;
}

api.onProgress((p) => {
  speedEl.textContent = p.totalSpeed > 0 ? fmtSpeed(p.totalSpeed) : 'Srot';
  subEl.textContent = p.active > 0 ? `${p.active} active · Drop URL` : 'Drop URL here';
});

document.getElementById('open').onclick = () => api.showMain();
document.getElementById('close').onclick = () => window.close();

pill.addEventListener('dragover', (e) => { e.preventDefault(); pill.classList.add('over'); });
pill.addEventListener('dragleave', () => pill.classList.remove('over'));
pill.addEventListener('drop', (e) => {
  e.preventDefault();
  pill.classList.remove('over');
  const txt = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '').trim();
  const url = txt.split(/\r?\n/).find((l) => /^(https?|ftp):\/\//i.test(l));
  if (url) api.widgetDropUrl(url);
});
