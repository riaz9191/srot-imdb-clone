'use strict';

const AD_URL_RE = new RegExp([
  '://[^/]*doubleclick\\.net/',
  '://[^/]*googlesyndication\\.com/',
  '://[^/]*googleadservices\\.com/',
  '://[^/]*google-analytics\\.com/',
  '://[^/]*googletagmanager\\.com/',
  'youtube\\.com/pagead/',
  'youtube\\.com/ptracking',
  'youtube\\.com/api/stats/ads',
  'youtube\\.com/get_midroll_info',
].join('|'), 'i');

const PLAYER_ADBLOCK_SCRIPT = `(() => {
  if (window.__srotYtmAdblock) return;
  window.__srotYtmAdblock = true;

  const style = document.createElement('style');
  style.textContent = \`
    ytmusic-mealbar-promo-renderer,
    .ytp-ad-module,
    .ytp-ad-overlay-container,
    .ytp-ad-player-overlay,
    #masthead-ad,
    ytd-banner-promo-renderer,
    ytd-ad-slot-renderer,
    ytd-in-feed-ad-layout-renderer,
    ytd-promoted-sparkles-web-renderer,
    ytd-player-legacy-desktop-watch-ads-renderer { display: none !important; }
  \`;
  (document.head || document.documentElement).appendChild(style);

  let wasMuted = null;
  function tick() {
    const player = document.querySelector('.html5-video-player');
    const video = document.querySelector('video');
    if (!player || !video) return;

    const adActive = player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting');
    if (adActive) {
      if (wasMuted === null) wasMuted = video.muted;
      video.muted = true;
      if (isFinite(video.duration) && video.duration > 0) {
        video.currentTime = video.duration;
      } else {
        video.playbackRate = 16;
      }
      const skip = document.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern');
      if (skip) skip.click();
    } else if (wasMuted !== null) {
      video.muted = wasMuted;
      video.playbackRate = 1;
      wasMuted = null;
    }
  }

  new MutationObserver(tick).observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class'],
  });
  setInterval(tick, 400);
})();`;

const hookedSessions = new WeakSet();

function attachYtmAdblock(view) {
  const wc = view.webContents;
  const ses = wc.session;
  if (!hookedSessions.has(ses)) {
    hookedSessions.add(ses);
    ses.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, callback) => {
      callback({ cancel: AD_URL_RE.test(details.url) });
    });
  }
  const inject = () => {
    if (!wc.isDestroyed()) wc.executeJavaScript(PLAYER_ADBLOCK_SCRIPT).catch(() => {});
  };
  wc.on('dom-ready', inject);
  wc.on('did-navigate-in-page', inject);
}

module.exports = { attachYtmAdblock };
