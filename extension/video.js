'use strict';
/* global chrome, document, window, MutationObserver, ResizeObserver, HTMLVideoElement, requestAnimationFrame */

(() => {
  const overlays = new Map();
  let contextVideo = null;
  let scheduled = false;
  const observer = new ResizeObserver(schedule);

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(update);
  }

  function showMessage(video, message) {
    const overlay = overlays.get(video);
    if (!overlay) return;
    overlay.message.textContent = message;
    overlay.message.hidden = false;
  }

  function addVideo(video) {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;z-index:2147483647;display:none;';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `
      :host { font: 13px/1.4 Arial, sans-serif; }
      button { background: #0d7a6b; color: white; border: 1px solid #fff9; border-radius: 6px;
        padding: 6px 10px; cursor: pointer; font: inherit; box-shadow: 0 2px 6px #0006; }
      button:focus-visible { outline: 2px solid white; outline-offset: 2px; }
      p { max-width: 260px; margin: 4px 0 0; padding: 6px 8px; border-radius: 5px;
        background: #182622; color: white; box-shadow: 0 2px 6px #0006; }
      [hidden] { display: none; }
    `;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '↓ এই ভিডিও ডাউনলোড';
    const message = document.createElement('p');
    message.hidden = true;
    message.setAttribute('role', 'status');
    root.append(style, button, message);
    button.addEventListener('click', async () => {
      const url = video.currentSrc || video.src;
      if (!/^https?:\/\//i.test(url)) {
        showMessage(video, 'এই ভিডিওর সরাসরি লিংক পাওয়া যায়নি। এক্সটেনশনের ভিডিও তালিকা দেখুন।');
        return;
      }
      button.disabled = true;
      try {
        const ok = await chrome.runtime.sendMessage({ type: 'send', item: { url, referrer: document.location.href } });
        showMessage(video, ok ? 'স্রোতে পাঠানো হয়েছে।' : 'স্রোতে পাঠানো যায়নি। স্রোত অ্যাপ চালু আছে কিনা দেখুন।');
      } catch {
        showMessage(video, 'এক্সটেনশনে যোগাযোগ করা যায়নি। এক্সটেনশনটি পুনরায় চালু করুন।');
      } finally {
        button.disabled = false;
      }
    });
    overlays.set(video, { host, message });
    document.documentElement.append(host);
    observer.observe(video);
  }

  function update() {
    scheduled = false;
    for (const video of document.querySelectorAll('video')) {
      if (!overlays.has(video)) addVideo(video);
    }
    for (const [video, { host }] of overlays) {
      if (!video.isConnected) {
        observer.unobserve(video);
        host.remove();
        overlays.delete(video);
        continue;
      }
      const fullscreen = document.fullscreenElement;
      const parent = fullscreen && fullscreen !== video && fullscreen.contains(video) ? fullscreen : document.documentElement;
      if (host.parentNode !== parent) parent.append(host);
      const rect = video.getBoundingClientRect();
      const visible = rect.width >= 80 && rect.height >= 60 && rect.bottom > 0 && rect.right > 0 &&
        rect.top < window.innerHeight && rect.left < window.innerWidth;
      host.style.display = visible ? 'block' : 'none';
      if (visible) {
        host.style.top = `${Math.max(0, rect.top) + 8}px`;
        host.style.left = `${Math.max(0, rect.left) + 8}px`;
      }
    }
  }

  document.addEventListener('contextmenu', (event) => {
    contextVideo = event.composedPath().find((node) => node instanceof HTMLVideoElement) || null;
  }, true);
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg.type === 'video-error') {
      const handled = overlays.has(contextVideo);
      if (handled) showMessage(contextVideo, msg.message);
      reply(handled);
    }
  });
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('scroll', schedule, true);
  window.addEventListener('resize', schedule);
  document.addEventListener('fullscreenchange', schedule);
  schedule();
})();
