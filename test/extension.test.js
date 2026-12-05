'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function videoPage(source) {
  const messages = [];
  const listeners = {};
  const videos = [];
  const frames = [];
  class Element {
    constructor(tag) {
      this.tag = tag;
      this.style = {};
      this.children = [];
      this.handlers = {};
      this.isConnected = true;
    }
    append(...children) { for (const child of children) { this.children.push(child); child.parentNode = this; } }
    attachShadow() { return (this.shadow = new Element('shadow')); }
    addEventListener(type, fn) { this.handlers[type] = fn; }
    setAttribute() {}
    remove() { this.isConnected = false; }
    contains(child) { return this.children.includes(child); }
  }
  class Video extends Element {
    constructor() { super('video'); this.currentSrc = source; }
    getBoundingClientRect() { return { top: 20, left: 30, width: 400, height: 300, bottom: 320, right: 430 }; }
  }
  const video = new Video();
  videos.push(video);
  const document = {
    documentElement: new Element('html'),
    location: { href: 'https://example.com/watch' },
    createElement: (tag) => new Element(tag),
    querySelectorAll: () => videos.filter((v) => v.isConnected),
    addEventListener: (type, fn) => { listeners[type] = fn; },
  };
  const chrome = { runtime: {
    sendMessage: async (msg) => { messages.push(msg); return true; },
    onMessage: { addListener: (fn) => { listeners.message = fn; } },
  } };
  vm.runInNewContext(fs.readFileSync('extension/video.js', 'utf8'), {
    document, chrome, HTMLVideoElement: Video,
    window: { innerWidth: 1000, innerHeight: 800, addEventListener() {} },
    MutationObserver: class { observe() {} },
    ResizeObserver: class { observe() {} unobserve() {} },
    requestAnimationFrame: (fn) => frames.push(fn),
  });
  frames.shift()();
  const host = document.documentElement.children[0];
  return { video, host, button: host.shadow.children[1], message: host.shadow.children[2], messages, listeners, frames, document };
}

test('floating video button sends the direct URL and frame referrer', async () => {
  const page = videoPage('https://cdn.example.com/movie.mp4');
  await page.button.handlers.click();
  assert.equal(page.messages[0].item.url, 'https://cdn.example.com/movie.mp4');
  assert.equal(page.messages[0].item.referrer, 'https://example.com/watch');
  assert.match(page.message.textContent, /পাঠানো হয়েছে/);
  assert.equal(page.host.style.left, '38px');
});

test('blob video reports the limitation without sending a download', async () => {
  const page = videoPage('blob:https://example.com/id');
  await page.button.handlers.click();
  assert.equal(page.messages.length, 0);
  assert.match(page.message.textContent, /সরাসরি লিংক পাওয়া যায়নি/);
  page.listeners.contextmenu({ composedPath: () => [page.video] });
  let handled;
  page.listeners.message({ type: 'video-error', message: 'failed' }, {}, (value) => { handled = value; });
  assert.equal(handled, true);
  assert.equal(page.message.textContent, 'failed');
});

function background() {
  const listeners = {};
  const sent = [];
  const pageMessages = [];
  const badges = [];
  const event = (name) => ({ addListener: (fn) => { listeners[name] = fn; } });
  const chrome = {
    storage: { local: { get: async () => ({}) } },
    cookies: { getAll: async () => [] },
    downloads: { onCreated: event('download') },
    contextMenus: { onInstalled: event('unused'), onClicked: event('click') },
    runtime: { onInstalled: event('install'), onMessage: event('message') },
    webRequest: { onHeadersReceived: event('headers') },
    tabs: {
      onRemoved: event('removed'), onUpdated: event('updated'),
      sendMessage: async (...args) => { pageMessages.push(args); return true; },
    },
    action: { setBadgeText: async (value) => badges.push(value) },
  };
  vm.runInNewContext(fs.readFileSync('extension/background.js', 'utf8'), {
    chrome, navigator: { userAgent: 'test' },
    fetch: async (_url, options) => { sent.push(JSON.parse(options.body)); return { ok: true }; },
  });
  return { listeners, sent, pageMessages, badges };
}

test('video context menu sends direct media with its frame referrer', async () => {
  const bg = background();
  await bg.listeners.click({ menuItemId: 'srot-media', srcUrl: 'https://cdn.example.com/movie.mp4', frameUrl: 'https://example.com/embed' }, { id: 7 });
  assert.equal(bg.sent[0].url, 'https://cdn.example.com/movie.mp4');
  assert.equal(bg.sent[0].referrer, 'https://example.com/embed');
});

test('video context menu reports unsupported sources in the originating frame', async () => {
  const bg = background();
  await bg.listeners.click({ menuItemId: 'srot-media', srcUrl: 'blob:https://example.com/id', frameId: 3 }, { id: 7 });
  assert.equal(bg.sent.length, 0);
  assert.equal(bg.pageMessages[0][0], 7);
  assert.equal(bg.pageMessages[0][2].frameId, 3);
  assert.match(bg.pageMessages[0][1].message, /সরাসরি লিংক পাওয়া যায়নি/);
});
