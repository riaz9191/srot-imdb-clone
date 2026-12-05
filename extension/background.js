'use strict';
/* global chrome */
const APP = 'http://127.0.0.1:47149';
const MEDIA_EXT = /\.(mp4|webm|mkv|mov|m4v|mp3|m4a|aac|ogg|flac|wav|3gp)(\?|$)/i;
const MIN_MEDIA = 512 * 1024;

async function getSettings() {
  const s = await chrome.storage.local.get({ intercept: true, minSizeKB: 0, silent: false });
  return s;
}

async function appAlive() {
  try {
    const r = await fetch(APP + '/ping', { headers: { 'X-Srot': '1' } });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

async function cookieHeader(url) {
  try {
    const list = await chrome.cookies.getAll({ url });
    return list.map((c) => `${c.name}=${c.value}`).join('; ') || undefined;
  } catch { return undefined; }
}

async function sendToApp({ url, referrer, filename }) {
  const { silent } = await getSettings();
  const body = { url, referrer, filename, silent: !!silent, cookies: await cookieHeader(url), userAgent: navigator.userAgent };
  const r = await fetch(APP + '/add', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Srot': '1' }, body: JSON.stringify(body) });
  return r.ok;
}

// ---- take over normal browser downloads ----
chrome.downloads.onCreated.addListener(async (item) => {
  const { intercept, minSizeKB } = await getSettings();
  if (!intercept) return;
  const url = item.finalUrl || item.url;
  if (!/^https?:/i.test(url)) return; // blob:, data: etc. stay in the browser
  if (minSizeKB && item.totalBytes > 0 && item.totalBytes < minSizeKB * 1024) return;
  const alive = await appAlive();
  if (!alive || alive.enabled === false) return;
  try {
    await chrome.downloads.cancel(item.id);
    await chrome.downloads.erase({ id: item.id });
  } catch { /* already finished */ }
  const name = item.filename ? item.filename.split(/[\\/]/).pop() : undefined;
  const ok = await sendToApp({ url, referrer: item.referrer, filename: name }).catch(() => false);
  if (!ok) chrome.downloads.download({ url }); // give it back to the browser
});

// ---- right-click menu ----
async function mediaError(tab, frameId, message) {
  try {
    const handled = await chrome.tabs.sendMessage(tab.id, { type: 'video-error', message }, { frameId });
    if (handled) return;
  } catch { /* The page may not allow content scripts. */ }
  await chrome.action.setBadgeText({ text: '!', tabId: tab.id });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: 'srot-link', title: 'স্রোত দিয়ে ডাউনলোড করুন (Download with Srot)', contexts: ['link'] });
  chrome.contextMenus.create({ id: 'srot-media', title: 'এই ভিডিও/অডিও স্রোতে নামান (Download media with Srot)', contexts: ['video', 'audio', 'image'] });
});
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const url = info.menuItemId === 'srot-link' ? info.linkUrl : info.srcUrl;
  if (!url || !/^https?:/i.test(url)) {
    if (info.menuItemId === 'srot-media' && tab?.id != null) {
      await mediaError(tab, info.frameId, 'এই মিডিয়ার সরাসরি লিংক পাওয়া যায়নি। এক্সটেনশনের মিডিয়া তালিকা দেখুন।');
    }
    return;
  }
  const ok = await sendToApp({ url, referrer: info.frameUrl || info.pageUrl || tab?.url }).catch(() => false);
  if (!ok) {
    if (info.menuItemId === 'srot-media' && tab?.id != null) {
      await mediaError(tab, info.frameId, 'স্রোতে পাঠানো যায়নি। স্রোত অ্যাপ চালু আছে কিনা দেখুন।');
    } else chrome.action.setBadgeText({ text: '!' });
  }
});

// ---- detect media files on each tab ----
const media = new Map(); // tabId -> Map(url -> info)
chrome.webRequest.onHeadersReceived.addListener((d) => {
  if (d.tabId < 0) return;
  const headers = Object.fromEntries((d.responseHeaders || []).map((x) => [x.name.toLowerCase(), x.value]));
  const type = (headers['content-type'] || '').toLowerCase();
  const size = Number(headers['content-length'] || 0);
  const range = /\/(\d+)$/.exec(headers['content-range'] || '');
  const total = range ? Number(range[1]) : size;
  const isMedia = /^(video|audio)\//.test(type) || (MEDIA_EXT.test(d.url) && !type.startsWith('text/'));
  if (!isMedia || total < MIN_MEDIA) return;
  let m = media.get(d.tabId);
  if (!m) media.set(d.tabId, (m = new Map()));
  const key = d.url.replace(/([?&])(range|bytestart|byteend|rn|rbuf)=[^&]*/gi, '$1');
  if (!m.has(key)) {
    m.set(key, { url: d.url, type: type || 'media', size: total });
    chrome.action.setBadgeBackgroundColor({ color: '#0d7a6b', tabId: d.tabId });
    chrome.action.setBadgeText({ text: String(m.size), tabId: d.tabId });
  }
}, { urls: ['<all_urls>'], types: ['media', 'xmlhttprequest', 'other'] }, ['responseHeaders']);

chrome.tabs.onRemoved.addListener((id) => media.delete(id));
chrome.tabs.onUpdated.addListener((id, info) => {
  if (info.status === 'loading' && info.url) { media.delete(id); chrome.action.setBadgeText({ text: '', tabId: id }); }
});

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  (async () => {
    if (msg.type === 'status') reply({ alive: !!(await appAlive()), ...(await getSettings()) });
    else if (msg.type === 'media') reply([...(media.get(msg.tabId)?.values() || [])]);
    else if (msg.type === 'send') reply(await sendToApp(msg.item).catch(() => false));
    else if (msg.type === 'set') { await chrome.storage.local.set(msg.values); reply(true); }
  })();
  return true;
});
