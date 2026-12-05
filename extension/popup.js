'use strict';
/* global chrome, document */
const msg = (m) => new Promise((r) => chrome.runtime.sendMessage(m, r));
const BN = '০১২৩৪৫৬৭৮৯';
const bn = (s) => String(s).replace(/\d/g, (d) => BN[d]);
function size(b) {
  if (!b) return 'অজানা আকার';
  const u = ['বাইট', 'কেবি', 'এমবি', 'জিবি'];
  let i = 0;
  while (b >= 1024 && i < 3) { b /= 1024; i++; }
  return bn(b.toFixed(i ? 1 : 0)) + ' ' + u[i];
}
function nameOf(url) {
  try { return decodeURIComponent(new URL(url).pathname.split('/').pop()) || url; } catch { return url; }
}

(async () => {
  const st = await msg({ type: 'status' });
  const dot = document.getElementById('dot');
  dot.textContent = st.alive ? 'সংযুক্ত' : 'অ্যাপ বন্ধ';
  dot.classList.toggle('on', st.alive);
  document.getElementById('warn').hidden = st.alive;
  const cb = document.getElementById('intercept');
  cb.checked = st.intercept;
  cb.onchange = () => msg({ type: 'set', values: { intercept: cb.checked } });
  const scb = document.getElementById('silent');
  scb.checked = !!st.silent;
  scb.onchange = () => msg({ type: 'set', values: { silent: scb.checked } });

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const list = await msg({ type: 'media', tabId: tab.id });
  const box = document.getElementById('media');
  if (!list.length) { box.innerHTML = '<div class="empty">কিছু পাওয়া যায়নি। ভিডিওটি একবার চালু করে দেখুন।</div>'; return; }
  for (const it of list) {
    const row = document.createElement('div');
    row.className = 'item';
    const info = document.createElement('div');
    const b = document.createElement('b'); b.textContent = nameOf(it.url); b.title = it.url;
    const s = document.createElement('span'); s.textContent = `${it.type} · ${size(it.size)}`;
    info.append(b, s);
    const btn = document.createElement('button');
    btn.textContent = 'নামান';
    btn.onclick = async () => {
      const ok = await msg({ type: 'send', item: { url: it.url, referrer: tab.url } });
      btn.textContent = ok ? '✓' : 'ব্যর্থ';
    };
    row.append(info, btn);
    box.append(row);
  }
})();
