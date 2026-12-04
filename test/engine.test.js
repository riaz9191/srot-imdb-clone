'use strict';
const nodeTest = require('node:test');
const test = (name, fn) => nodeTest(name, { timeout: 30000 }, fn);
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Manager } = require('../engine/manager');
const { filenameFromDisposition, uniqueName, categorize, looksDownloadable } = require('../engine/util');

const DATA = crypto.randomBytes(5 * 1024 * 1024 + 12345);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function startServer({ ranges = true, slow = 0, failFirst = 0 } = {}) {
  let failures = failFirst;
  const server = http.createServer((req, res) => {
    if (failures > 0 && req.headers.range && req.headers.range !== 'bytes=0-') { failures--; req.socket.destroy(); return; }
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    let start = 0, end = DATA.length - 1;
    const headers = { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="test file.zip"' };
    if (ranges && m) {
      start = Number(m[1]); end = m[2] ? Number(m[2]) : end;
      res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${DATA.length}`, 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes' });
    } else {
      res.writeHead(200, { ...headers, 'Content-Length': DATA.length });
    }
    const body = DATA.subarray(start, end + 1);
    if (!slow) return res.end(body);
    let off = 0;
    const iv = setInterval(() => {
      if (res.destroyed) return clearInterval(iv);
      const chunk = body.subarray(off, off + 64 * 1024);
      off += chunk.length;
      if (!chunk.length) { clearInterval(iv); return res.end(); }
      res.write(chunk);
    }, slow);
    res.on('close', () => clearInterval(iv));
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'srot-test-')); }

function waitFor(mgr, id, statuses) {
  return new Promise((resolve) => {
    const check = () => {
      const d = mgr.get(id);
      if (d && statuses.includes(d.status)) { mgr.off('changed', check); resolve(d); }
    };
    mgr.on('changed', check);
    check();
  });
}

function makeManager(dir, settings = {}) {
  return new Manager({ stateFile: path.join(dir, 'state.json'), getSettings: () => ({ maxActive: 3, connections: 8, ...settings }) });
}

test('probe reads size, resume support and filename', async () => {
  const server = await startServer();
  const dir = tmpdir();
  const mgr = makeManager(dir);
  const info = await mgr.probe(`http://127.0.0.1:${server.address().port}/x`);
  assert.strictEqual(info.size, DATA.length);
  assert.strictEqual(info.resumable, true);
  assert.strictEqual(info.filename, 'test file.zip');
  await mgr.shutdown(); server.close();
});

test('multi-connection download produces an identical file', async () => {
  const server = await startServer();
  const dir = tmpdir();
  const mgr = makeManager(dir);
  const d = mgr.add({ url: `http://127.0.0.1:${server.address().port}/f.zip`, filename: 'f.zip', dir });
  const done = await waitFor(mgr, d.id, ['completed', 'error']);
  assert.strictEqual(done.status, 'completed', done.error);
  assert.ok(done.segments.length >= 8);
  assert.strictEqual(sha(fs.readFileSync(path.join(dir, 'f.zip'))), sha(DATA));
  assert.ok(!fs.existsSync(path.join(dir, 'f.zip.part')));
  await mgr.shutdown(); server.close();
});

test('pause, persist, reload and resume keeps the file intact', async () => {
  const server = await startServer({ slow: 60 });
  const dir = tmpdir();
  let mgr = makeManager(dir, { connections: 4 });
  const d = mgr.add({ url: `http://127.0.0.1:${server.address().port}/f.zip`, filename: 'f.zip', dir });
  await new Promise((r) => setTimeout(r, 400));
  mgr.pause(d.id);
  const paused = await waitFor(mgr, d.id, ['paused']);
  const { downloadedBytes } = require('../engine/task');
  const got = downloadedBytes(paused);
  assert.ok(got > 0 && got < DATA.length, `partial bytes ${got}`);
  await mgr.shutdown();

  // simulate app restart
  mgr = makeManager(dir, { connections: 4 });
  assert.strictEqual(mgr.get(d.id).status, 'paused');
  mgr.resume(d.id);
  const done = await waitFor(mgr, d.id, ['completed', 'error']);
  assert.strictEqual(done.status, 'completed', done.error);
  assert.strictEqual(sha(fs.readFileSync(path.join(dir, 'f.zip'))), sha(DATA));
  await mgr.shutdown(); server.close();
});

test('server without range support falls back to a single stream', async () => {
  const server = await startServer({ ranges: false });
  const dir = tmpdir();
  const mgr = makeManager(dir);
  const d = mgr.add({ url: `http://127.0.0.1:${server.address().port}/f.zip`, filename: 'f.zip', dir });
  const done = await waitFor(mgr, d.id, ['completed', 'error']);
  assert.strictEqual(done.status, 'completed', done.error);
  assert.strictEqual(done.resumable, false);
  assert.strictEqual(sha(fs.readFileSync(path.join(dir, 'f.zip'))), sha(DATA));
  await mgr.shutdown(); server.close();
});

test('dropped connections are retried', async () => {
  const server = await startServer({ failFirst: 3 });
  const dir = tmpdir();
  const mgr = makeManager(dir, { connections: 4 });
  const d = mgr.add({ url: `http://127.0.0.1:${server.address().port}/f.zip`, filename: 'f.zip', dir });
  const done = await waitFor(mgr, d.id, ['completed', 'error']);
  assert.strictEqual(done.status, 'completed', done.error);
  assert.strictEqual(sha(fs.readFileSync(path.join(dir, 'f.zip'))), sha(DATA));
  await mgr.shutdown(); server.close();
});

test('speed limiter caps throughput', async () => {
  const server = await startServer();
  const dir = tmpdir();
  const mgr = makeManager(dir);
  mgr.setSpeedLimit(2048); // 2 MB/s for a ~5 MB file -> at least ~2s
  const t0 = Date.now();
  const d = mgr.add({ url: `http://127.0.0.1:${server.address().port}/f.zip`, filename: 'f.zip', dir });
  const done = await waitFor(mgr, d.id, ['completed', 'error']);
  assert.strictEqual(done.status, 'completed');
  assert.ok(Date.now() - t0 > 1200, `took ${Date.now() - t0}ms`);
  await mgr.shutdown(); server.close();
});

test('HTTP 404 ends in error state', async () => {
  const server = http.createServer((q, s) => { s.writeHead(404); s.end(); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = tmpdir();
  const mgr = makeManager(dir);
  const d = mgr.add({ url: `http://127.0.0.1:${server.address().port}/nope.zip`, filename: 'nope.zip', dir });
  const done = await waitFor(mgr, d.id, ['completed', 'error']);
  assert.strictEqual(done.status, 'error');
  assert.match(done.error, /404/);
  await mgr.shutdown(); server.close();
});

test('utils', () => {
  assert.strictEqual(filenameFromDisposition("attachment; filename*=UTF-8''%E0%A6%AC%E0%A6%87.pdf"), 'বই.pdf');
  assert.strictEqual(categorize('movie.MKV'), 'video');
  assert.strictEqual(categorize('setup.exe'), 'program');
  assert.ok(looksDownloadable('https://x.com/a/b.zip?x=1'));
  assert.ok(!looksDownloadable('https://x.com/page.html'));
  const dir = tmpdir();
  fs.writeFileSync(path.join(dir, 'a.zip'), '');
  assert.strictEqual(uniqueName(dir, 'a.zip'), 'a (1).zip');
});
