'use strict';
/**
 * One running download. Splits the file into byte ranges fetched in parallel,
 * and when a connection finishes its range it takes over half of the biggest
 * range still in progress (dynamic segmentation), so all connections stay busy
 * until the end. Works the same over HTTP(S) and FTP.
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { EventEmitter } = require('events');
const { sleep, pickFilename } = require('./util');
const { httpFetch, isFtp, ftpProbe, ftpRange } = require('./net');

const MIN_SPLIT = 512 * 1024; // don't split ranges with less than 2×this left
const MAX_RETRIES = 8;

function buildHeaders(d, extra = {}) {
  const h = {
    'User-Agent': d.userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Srot/1.1',
    'Accept': '*/*',
    'Accept-Encoding': 'identity',
    ...extra,
  };
  if (d.referrer) h['Referer'] = d.referrer;
  if (d.cookies) h['Cookie'] = d.cookies;
  return h;
}

/** Ask the server about a URL: final size, whether ranges work, suggested filename. */
async function probe(d, signal, insecure = false) {
  if (isFtp(d.url)) return ftpProbe(d.url, signal);
  const res = await httpFetch(d.url, { headers: buildHeaders(d, { Range: 'bytes=0-' }), signal }, insecure);
  try {
    let size = null;
    let resumable = false;
    if (res.status === 206) {
      const m = /\/(\d+)\s*$/.exec(res.headers.get('content-range') || '');
      if (m) { size = Number(m[1]); resumable = true; }
    } else if (res.ok) {
      const cl = res.headers.get('content-length');
      size = cl != null ? Number(cl) : null;
    } else {
      throw new Error(`HTTP ${res.status}`);
    }
    const mime = res.headers.get('content-type') || '';
    return {
      url: res.url || d.url,
      size,
      resumable: resumable && size > 0,
      mime,
      filename: pickFilename({ disposition: res.headers.get('content-disposition'), url: res.url || d.url, mime }),
    };
  } finally {
    res.body?.cancel().catch(() => {});
  }
}

function makeSegments(size, connections) {
  if (!size) return [];
  const n = Math.max(1, Math.min(connections, Math.ceil(size / MIN_SPLIT)));
  const part = Math.floor(size / n);
  const segs = [];
  for (let i = 0; i < n; i++) {
    const start = i * part;
    const end = i === n - 1 ? size - 1 : start + part - 1;
    segs.push({ start, end, pos: start });
  }
  return segs;
}

function downloadedBytes(d) {
  if (!d.segments || !d.segments.length) return d.status === 'completed' ? (d.size || 0) : 0;
  if (!d.resumable) return d.segments[0].pos;
  let sum = 0;
  for (const s of d.segments) sum += Math.max(0, Math.min(s.pos, s.end + 1) - s.start);
  return sum;
}

class Task extends EventEmitter {
  /**
   * @param {object} d  the persisted download record
   * @param {RateLimiter} limiter  shared speed limit
   * @param {{ insecure?: boolean }} [opts]
   */
  constructor(d, limiter, opts = {}) {
    super();
    this.d = d;
    this.limiter = limiter;
    this.insecure = !!opts.insecure;
    this.ctrl = new AbortController();
    this.stopped = false;
    this.bytes = 0; // bytes received since start, for speed sampling
    this.active = new Set();
    this.fh = null;
    this.err = null;
  }

  get partPath() { return path.join(this.d.dir, this.d.filename + '.part'); }
  get url() { return this.d.finalUrl || this.d.url; }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.ctrl.abort();
  }

  async run() {
    const d = this.d;
    try {
      d.status = 'connecting';
      d.error = null;
      await fsp.mkdir(d.dir, { recursive: true });
      const canResume = d.resumable && d.segments?.length && fs.existsSync(this.partPath);
      if (!canResume) {
        const info = await probe(d, this.ctrl.signal, this.insecure);
        d.finalUrl = info.url;
        d.size = info.size;
        d.resumable = info.resumable;
        if (!d.mime) d.mime = info.mime;
        const fh = await fsp.open(this.partPath, 'w');
        if (d.resumable) await fh.truncate(d.size);
        await fh.close();
        d.segments = d.resumable ? makeSegments(d.size, d.connections) : [{ start: 0, end: null, pos: 0 }];
      }
      if (this.stopped) throw new Error('stopped');
      this.fh = await fsp.open(this.partPath, 'r+');
      d.status = 'downloading';
      if (d.resumable) {
        const n = Math.max(1, d.connections);
        await Promise.all(Array.from({ length: n }, () => this.worker()));
      } else {
        await this.single();
      }
      await this.fh.close();
      this.fh = null;
      if (this.stopped) { d.status = 'paused'; return; }
      if (this.err) throw this.err;
      if (d.resumable && downloadedBytes(d) < d.size) throw new Error('incomplete');

      const finalPath = path.join(d.dir, d.filename);
      await fsp.rename(this.partPath, finalPath);
      if (!d.resumable) d.size = d.segments[0].pos;
      d.status = 'completed';
      d.completedAt = Date.now();
    } catch (e) {
      if (this.fh) { await this.fh.close().catch(() => {}); this.fh = null; }
      if (this.stopped) d.status = 'paused';
      else { d.status = 'error'; d.error = friendlyError(e); }
    } finally {
      this.emit('end', d);
    }
  }

  /** Each worker repeatedly claims an unfinished range, or splits the biggest one in progress. */
  async worker() {
    while (!this.stopped && !this.err) {
      let seg = this.d.segments.find((s) => !this.active.has(s) && s.pos <= s.end);
      if (!seg) seg = this.splitLargest();
      if (!seg) return;
      this.active.add(seg);
      try { await this.runSegment(seg); }
      catch (e) { if (!this.stopped && !this.err) { this.err = e; this.ctrl.abort(); } }
      finally { this.active.delete(seg); }
    }
  }

  splitLargest() {
    let best = null;
    let bestLeft = 0;
    for (const s of this.active) {
      const left = s.end - s.pos + 1;
      if (left > bestLeft) { best = s; bestLeft = left; }
    }
    if (!best || bestLeft < MIN_SPLIT * 2) return null;
    const mid = best.pos + Math.floor(bestLeft / 2);
    const seg = { start: mid, end: best.end, pos: mid };
    best.end = mid - 1;
    // keep segments ordered by start for nicer visualisation
    const i = this.d.segments.indexOf(best);
    this.d.segments.splice(i + 1, 0, seg);
    return seg;
  }

  /** Bytes from `start` (to `end` when given). HTTP asks for exactly that range; FTP starts at the offset. */
  async *rangeStream(start, end) {
    if (isFtp(this.url)) { yield* ftpRange(this.url, start, this.ctrl.signal); return; }
    const ranged = end != null;
    const res = await httpFetch(this.url, {
      headers: buildHeaders(this.d, ranged ? { Range: `bytes=${start}-${end}` } : {}),
      signal: this.ctrl.signal,
    }, this.insecure);
    if (ranged && res.status !== 206) {
      res.body?.cancel().catch(() => {});
      throw new Error(res.status === 200 ? 'server stopped supporting resume' : `HTTP ${res.status}`);
    }
    if (!res.ok) { res.body?.cancel().catch(() => {}); throw new Error(`HTTP ${res.status}`); }
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        yield Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      }
    } finally {
      reader.cancel().catch(() => {});
    }
  }

  async runSegment(seg) {
    let attempt = 0;
    while (seg.pos <= seg.end && !this.stopped && !this.err) {
      try {
        for await (let buf of this.rangeStream(seg.pos, seg.end)) {
          await this.limiter.take(buf.length);
          const left = seg.end - seg.pos + 1; // re-read: another worker may have split this range
          if (left <= 0) break;
          if (buf.length > left) buf = buf.subarray(0, left);
          const at = seg.pos;
          seg.pos += buf.length;
          this.bytes += buf.length;
          await this.fh.write(buf, 0, buf.length, at);
          if (seg.pos > seg.end) break;
        }
        if (seg.pos <= seg.end && !this.stopped && !this.err) throw new Error('connection closed early');
        attempt = 0;
      } catch (e) {
        if (this.stopped || this.err) return;
        if (++attempt > MAX_RETRIES || /^HTTP 4\d\d/.test(e.message) || isCertError(e)) throw e;
        await sleep(Math.min(1000 * attempt, 8000));
      }
    }
  }

  /** Servers without range support: one plain stream, restarts from zero after a pause. */
  async single() {
    const seg = this.d.segments[0];
    try {
      for await (const buf of this.rangeStream(0, null)) {
        await this.limiter.take(buf.length);
        const at = seg.pos;
        seg.pos += buf.length;
        this.bytes += buf.length;
        await this.fh.write(buf, 0, buf.length, at);
      }
    } catch (e) {
      if (!this.stopped) throw e;
    }
  }
}

function isCertError(e) {
  const code = e?.cause?.code || e?.code || '';
  return /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/i.test(code);
}

/** Turn low-level errors into something a person can act on. */
function friendlyError(e) {
  if (isCertError(e)) return 'certificate error: turn on "ignore certificate errors" in Settings for this server';
  const code = e?.cause?.code || e?.code;
  if (code === 'ECONNREFUSED') return 'server refused the connection';
  if (code === 'ENOTFOUND') return 'server not found';
  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return 'connection timed out';
  return e?.message || String(e);
}

module.exports = { Task, probe, makeSegments, downloadedBytes, buildHeaders, friendlyError };
