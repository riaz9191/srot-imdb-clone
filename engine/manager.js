'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { Task, probe, downloadedBytes } = require('./task');
const { YtTask } = require('./ytm');
const { SUPPORTED } = require('./net');
const { listFolder } = require('./folder');
const { categorize, uniqueName, sanitizeFilename, sleep } = require('./util');

/** Token bucket shared by every connection, so the limit applies to the total speed. */
class RateLimiter {
  constructor(bytesPerSec = 0) { this.set(bytesPerSec); }
  set(bps) { this.rate = Math.max(0, Number(bps) || 0); this.tokens = this.rate; this.last = Date.now(); }
  async take(n) {
    for (;;) {
      if (!this.rate) return;
      const now = Date.now();
      this.tokens = Math.min(this.rate, this.tokens + ((now - this.last) / 1000) * this.rate);
      this.last = now;
      if (this.tokens >= n || this.tokens >= this.rate) { this.tokens -= n; return; }
      await sleep(Math.max(10, Math.min(250, ((n - this.tokens) / this.rate) * 1000)));
    }
  }
}

const PUBLIC_FIELDS = ['id', 'url', 'filename', 'dir', 'size', 'resumable', 'status', 'error', 'connections',
  'category', 'addedAt', 'completedAt', 'mime', 'referrer'];

class Manager extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.stateFile  where the download list is saved
   * @param {() => object} o.getSettings  live settings (maxActive, connections…)
   */
  constructor({ stateFile, binDir, getSettings }) {
    super();
    this.stateFile = stateFile;
    this.binDir = binDir;
    this.getSettings = getSettings;
    this.items = [];
    this.tasks = new Map();
    this.speeds = new Map();
    this.limiter = new RateLimiter();
    this.saveTimer = null;
    this.load();
    this.ticker = setInterval(() => this.tick(), 500);
  }

  load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      this.items = (data.items || []).map((d) => {
        if (['downloading', 'connecting'].includes(d.status)) d.status = 'paused';
        if (d.status === 'queued') d.status = 'later';
        return d;
      });
    } catch { this.items = []; }
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 300);
  }

  saveNow() {
    clearTimeout(this.saveTimer);
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
      const tmp = this.stateFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, items: this.items }));
      fs.renameSync(tmp, this.stateFile);
    } catch (e) { console.error('save failed', e); }
  }

  get(id) { return this.items.find((d) => d.id === id); }

  findDuplicate({ url, filename, dir } = {}) {
    const targetName = filename ? sanitizeFilename(filename).toLowerCase() : '';
    const byStatus = (a, b) => (b.status === 'completed' ? 1 : 0) - (a.status === 'completed' ? 1 : 0);
    const matches = this.items.filter((d) =>
      (url && d.url === url) ||
      (targetName && dir && d.dir === dir && d.filename.toLowerCase() === targetName)
    );
    return matches.sort(byStatus)[0] || null;
  }

  refreshUrl(id, newUrl) {
    if (!SUPPORTED.test(newUrl || '')) throw new Error('invalid url');
    const d = this.get(id);
    if (!d) throw new Error('not found');
    if (this.tasks.has(id)) throw new Error('pause first');
    d.url = newUrl;
    d.error = null;
    this.save();
    this.resume(id);
    this.emit('changed');
    return d;
  }

  setSpeedLimit(kbps) { this.limiter.set((Number(kbps) || 0) * 1024); }

  async probe(url, extra = {}) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15000);
    try { return await probe({ url, ...extra }, ctrl.signal, !!this.getSettings().insecureTLS); }
    finally { clearTimeout(t); }
  }

  /** Files in a server folder (HTML index or FTP), for the folder download dialog. */
  async listFolder(url, { recursive = false, referrer, cookies } = {}) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 60000);
    try { return await listFolder(url, { recursive, referrer, cookies, insecure: !!this.getSettings().insecureTLS, signal: ctrl.signal }); }
    finally { clearTimeout(t); }
  }

  /** Add several downloads in one go (folder download). Returns how many were added. */
  addMany(list, { start = true, connections } = {}) {
    let n = 0;
    for (const o of list) {
      try { this.add({ ...o, start, connections, _batch: true }); n++; } catch { /* skip bad entry */ }
    }
    this.save();
    this.pump();
    this.emit('changed');
    return n;
  }

  /** Add a download. start=true queues it to begin as soon as a slot is free; otherwise it waits in the queue. */
  add({ url, filename, dir, connections, start = true, referrer, cookies, userAgent, size, mime, _batch }) {
    if (!SUPPORTED.test(url || '')) throw new Error('invalid url');
    const taken = new Set(this.items.filter((d) => d.status !== 'completed').map((d) => path.join(d.dir, d.filename).toLowerCase()));
    const name = uniqueName(dir, sanitizeFilename(filename), taken);
    const d = {
      id: crypto.randomUUID(),
      url, filename: name, dir,
      size: size ?? null, resumable: false, segments: [],
      status: start ? 'queued' : 'later', error: null,
      connections: Math.min(32, Math.max(1, connections || this.getSettings().connections || 8)),
      category: categorize(name),
      addedAt: Date.now(), completedAt: null,
      referrer: referrer || null, cookies: cookies || null, userAgent: userAgent || null, mime: mime || null,
    };
    this.items.unshift(d);
    if (!_batch) { this.save(); this.pump(); this.emit('changed'); }
    return d;
  }

  /** Add a YouTube / YouTube Music download handled by YtTask (yt-dlp). */
  addYtm({ url, title, format = 'm4a', dir }) {
    if (!/^https?:\/\/([a-z0-9-]+\.)?(youtube\.com|youtu\.be)\//i.test(url || '')) throw new Error('invalid youtube url');
    const fmt = ['m4a', 'mp3', 'opus', 'mp4', 'mp4-720'].includes(format) ? format : 'm4a';
    const ext = fmt.startsWith('mp4') ? 'mp4' : fmt;
    const cleanTitle = (title || 'YouTube').replace(/\s*-\s*YouTube(\s+Music)?$/i, '').trim() || 'YouTube';
    const name = sanitizeFilename(`${cleanTitle}.${ext}`);
    const d = {
      id: crypto.randomUUID(),
      url, filename: name, dir,
      size: null, downloadedBytes: 0, resumable: false, segments: [],
      status: 'queued', error: null,
      connections: 1,
      category: ext === 'mp4' ? 'video' : 'audio',
      ytmFormat: fmt,
      addedAt: Date.now(), completedAt: null,
      referrer: url, cookies: null, userAgent: null, mime: null,
    };
    this.items.unshift(d);
    this.save();
    this.pump();
    this.emit('changed');
    return d;
  }

  activeCount() { return this.tasks.size; }

  /** Start queued items while there are free slots. */
  pump() {
    const max = Math.max(1, this.getSettings().maxActive || 3);
    const waiting = this.items.filter((d) => d.status === 'queued').reverse(); // oldest first
    for (const d of waiting) {
      if (this.tasks.size >= max) break;
      this.startTask(d);
    }
    if (this.tasks.size === 0 && !this.items.some((d) => d.status === 'queued')) this.emit('idle');
  }

  startTask(d) {
    if (this.tasks.has(d.id) || d.status === 'completed') return;
    const task = d.ytmFormat
      ? new YtTask(d, { binDir: this.binDir })
      : new Task(d, this.limiter, { insecure: !!this.getSettings().insecureTLS });
    this.tasks.set(d.id, task);
    this.speeds.set(d.id, { last: 0, speed: 0 });
    task.on('end', () => {
      this.tasks.delete(d.id);
      this.speeds.delete(d.id);
      this.save();
      if (d.status === 'completed') this.emit('completed', this.publicItem(d));
      if (d.status === 'error') this.emit('failed', this.publicItem(d));
      this.emit('changed');
      this.pump();
    });
    task.run();
    this.emit('changed');
  }

  resume(id) {
    const d = this.get(id);
    if (!d || this.tasks.has(id) || d.status === 'completed') return;
    this.startTask(d);
  }

  pause(id) {
    const d = this.get(id);
    if (!d) return;
    const t = this.tasks.get(id);
    if (t) t.stop();
    else if (['queued', 'later', 'error'].includes(d.status)) { d.status = 'paused'; this.save(); this.emit('changed'); }
  }

  pauseAll() { for (const d of this.items) if (d.status !== 'completed') this.pause(d.id); }

  startQueue() {
    for (const d of [...this.items].reverse()) if (d.status === 'later') d.status = 'queued';
    this.save();
    this.pump();
    this.emit('changed');
  }

  stopQueue() {
    for (const d of this.items) if (d.status === 'queued') d.status = 'later';
    this.emit('changed');
  }

  async waitStopped(id) {
    const t = this.tasks.get(id);
    if (!t) return;
    await new Promise((r) => { t.once('end', r); t.stop(); });
  }

  async remove(id, deleteFile = false) {
    const d = this.get(id);
    if (!d) return;
    await this.waitStopped(id);
    this.items = this.items.filter((x) => x.id !== id);
    const full = path.join(d.dir, d.filename);
    await fsp.unlink(full + '.part').catch(() => {});
    if (deleteFile && d.status === 'completed') await fsp.unlink(full).catch(() => {});
    this.save();
    this.emit('changed');
  }

  async restart(id) {
    const d = this.get(id);
    if (!d) return;
    await this.waitStopped(id);
    await fsp.unlink(path.join(d.dir, d.filename + '.part')).catch(() => {});
    if (d.status === 'completed') await fsp.unlink(path.join(d.dir, d.filename)).catch(() => {});
    Object.assign(d, { segments: [], status: 'queued', error: null, completedAt: null });
    this.startTask(d);
  }

  async shutdown() {
    clearInterval(this.ticker);
    await Promise.all([...this.tasks.keys()].map((id) => this.waitStopped(id)));
    this.saveNow();
  }

  tick() {
    let total = 0;
    for (const [id, t] of this.tasks) {
      const s = this.speeds.get(id);
      const delta = t.bytes - s.last;
      s.last = t.bytes;
      const inst = delta * 2; // 500ms tick
      s.speed = s.speed ? s.speed * 0.7 + inst * 0.3 : inst;
      total += s.speed;
    }
    if (this.tasks.size) this.save();
    this.emit('progress', { items: this.items.map((d) => this.publicItem(d)), totalSpeed: total, active: this.tasks.size });
  }

  publicItem(d) {
    const o = {};
    for (const k of PUBLIC_FIELDS) o[k] = d[k];
    o.downloaded = d.ytmFormat ? (d.downloadedBytes || 0) : downloadedBytes(d);
    const sp = this.speeds.get(d.id);
    o.speed = sp ? sp.speed : 0;
    o.eta = o.speed > 0 && d.size ? (d.size - o.downloaded) / o.speed : null;
    o.segments = (d.segments || []).map((s) => [s.start, s.end, s.pos]);
    o.liveConnections = this.tasks.get(d.id)?.active.size || 0;
    return o;
  }

  snapshot() {
    return { items: this.items.map((d) => this.publicItem(d)), totalSpeed: 0, active: this.tasks.size };
  }
}

module.exports = { Manager, RateLimiter };
