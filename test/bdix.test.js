'use strict';
// FTP downloads, self-signed HTTPS and folder listing: the things BDIX file servers need.
const nodeTest = require('node:test');
const test = (name, fn) => nodeTest(name, { timeout: 30000 }, fn);
const assert = require('node:assert');
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { FtpSrv } = require('ftp-srv');
const selfsigned = require('selfsigned');
const { Manager } = require('../engine/manager');
const { listFolder, parseIndex } = require('../engine/folder');

const DATA = crypto.randomBytes(3 * 1024 * 1024 + 777);
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const tmpdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'srot-bdix-'));

function makeManager(dir, settings = {}) {
  return new Manager({ stateFile: path.join(dir, 'state.json'), getSettings: () => ({ maxActive: 3, connections: 4, ...settings }) });
}
function waitFor(mgr, id, statuses) {
  return new Promise((resolve) => {
    const check = () => { const d = mgr.get(id); if (d && statuses.includes(d.status)) { mgr.off('changed', check); resolve(d); } };
    mgr.on('changed', check);
    check();
  });
}

const quietLog = { child() { return this; }, info() {}, debug() {}, trace() {}, warn() {}, error() {}, fatal() {} };
async function startFtp(root) {
  const port = 21000 + Math.floor(Math.random() * 3000);
  const srv = new FtpSrv({ url: `ftp://127.0.0.1:${port}`, anonymous: true, pasv_url: '127.0.0.1', pasv_min: 40000, pasv_max: 40999, log: quietLog });
  srv.on('login', (_d, resolve) => resolve({ root }));
  await srv.listen();
  return { srv, port };
}

test('FTP: multi-connection download with REST matches the original', async () => {
  const root = tmpdir();
  fs.mkdirSync(path.join(root, 'Movies'));
  fs.writeFileSync(path.join(root, 'Movies', 'film one.mkv'), DATA);
  const { srv, port } = await startFtp(root);
  const dir = tmpdir();
  const mgr = makeManager(dir);
  const info = await mgr.probe(`ftp://127.0.0.1:${port}/Movies/film%20one.mkv`);
  assert.strictEqual(info.size, DATA.length);
  assert.strictEqual(info.resumable, true);
  assert.strictEqual(info.filename, 'film one.mkv');
  const d = mgr.add({ url: `ftp://127.0.0.1:${port}/Movies/film%20one.mkv`, filename: 'film one.mkv', dir });
  const done = await waitFor(mgr, d.id, ['completed', 'error']);
  assert.strictEqual(done.status, 'completed', done.error);
  assert.ok(done.segments.length >= 4);
  assert.strictEqual(sha(fs.readFileSync(path.join(dir, 'film one.mkv'))), sha(DATA));
  await mgr.shutdown();
  await srv.close();
});

test('FTP: folder listing walks subfolders', async () => {
  const root = tmpdir();
  fs.mkdirSync(path.join(root, 'Series', 'Season 1'), { recursive: true });
  fs.writeFileSync(path.join(root, 'Series', 'Season 1', 'E01.mp4'), 'a');
  fs.writeFileSync(path.join(root, 'Series', 'Season 1', 'E02.mp4'), 'bb');
  fs.writeFileSync(path.join(root, 'Series', 'poster.jpg'), 'ccc');
  const { srv, port } = await startFtp(root);
  const flat = await listFolder(`ftp://127.0.0.1:${port}/Series/`);
  assert.deepStrictEqual(flat.files.map((f) => f.name), ['poster.jpg']);
  assert.strictEqual(flat.name, 'Series');
  const deep = await listFolder(`ftp://127.0.0.1:${port}/Series/`, { recursive: true });
  const names = deep.files.map((f) => `${f.rel}|${f.name}|${f.size}`).sort();
  assert.deepStrictEqual(names, ['Season 1|E01.mp4|1', 'Season 1|E02.mp4|2', '|poster.jpg|3']);
  assert.match(deep.files.find((f) => f.name === 'E01.mp4').url, /\/Series\/Season%201\/E01\.mp4$/);
  await srv.close();
});

test('HTTPS with a self-signed certificate fails by default and works with the switch on', async () => {
  const pems = await selfsigned.generate([{ name: 'commonName', value: '127.0.0.1' }], { days: 1, keySize: 2048 });
  const server = https.createServer({ key: pems.private, cert: pems.cert }, (req, res) => {
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    if (m) {
      const s = +m[1], e = m[2] ? +m[2] : DATA.length - 1;
      res.writeHead(206, { 'Content-Range': `bytes ${s}-${e}/${DATA.length}`, 'Content-Length': e - s + 1 });
      return res.end(DATA.subarray(s, e + 1));
    }
    res.writeHead(200, { 'Content-Length': DATA.length });
    res.end(DATA);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `https://127.0.0.1:${server.address().port}/file.zip`;

  const dir = tmpdir();
  const settings = { insecureTLS: false };
  const mgr = makeManager(dir, settings);
  mgr.getSettings = () => ({ maxActive: 3, connections: 4, ...settings });
  const bad = mgr.add({ url, filename: 'file.zip', dir });
  const failed = await waitFor(mgr, bad.id, ['completed', 'error']);
  assert.strictEqual(failed.status, 'error');
  assert.match(failed.error, /certificate/);

  settings.insecureTLS = true;
  mgr.resume(bad.id);
  const ok = await waitFor(mgr, bad.id, ['completed', 'error']);
  assert.strictEqual(ok.status, 'completed', ok.error);
  assert.strictEqual(sha(fs.readFileSync(path.join(dir, 'file.zip'))), sha(DATA));
  await mgr.shutdown();
  server.close();
});

test('HTTP folder index: files, subfolders, and links that are not part of the folder', async () => {
  const pages = {
    '/Data/Movies/': `<html><body><h1>Index of /Data/Movies</h1><table>
      <tr><td><a href="?C=N;O=D">Name</a></td></tr>
      <tr><td><a href="/Data/">Parent Directory</a></td></tr>
      <tr><td><a href="Interstellar%20(2014)/">Interstellar (2014)/</a></td></tr>
      <tr><td><a href="trailer.mp4">trailer.mp4</a></td></tr>
      <tr><td><a href='/Data/Movies/readme.txt'>readme.txt</a></td></tr>
      <tr><td><a href="https://other.example/ad.exe">ad</a></td></tr>
      <tr><td><a href="trailer.mp4#x">dup</a></td></tr>
    </table></body></html>`,
    '/Data/Movies/Interstellar%20(2014)/': `<pre><a href="../">../</a>
      <a href="Interstellar.2014.1080p.mkv">Interstellar.2014.1080p.mkv</a>
      <a href="Subs/">Subs/</a></pre>`,
    '/Data/Movies/Interstellar%20(2014)/Subs/': '<a href="bn.srt">bn.srt</a>',
  };
  const server = http.createServer((req, res) => {
    if (req.url === '/Data/Movies') { res.writeHead(301, { Location: '/Data/Movies/' }); return res.end(); }
    const body = pages[req.url];
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const flat = await listFolder(`${base}/Data/Movies`);
  assert.strictEqual(flat.name, 'Movies');
  assert.deepStrictEqual(flat.files.map((f) => f.name).sort(), ['readme.txt', 'trailer.mp4']);

  const deep = await listFolder(`${base}/Data/Movies/`, { recursive: true });
  const got = deep.files.map((f) => `${f.rel}|${f.name}`).sort();
  assert.deepStrictEqual(got, ['Interstellar (2014)/Subs|bn.srt', 'Interstellar (2014)|Interstellar.2014.1080p.mkv', '|readme.txt', '|trailer.mp4']);
  server.close();
});

test('parseIndex ignores sort links, parents and other hosts', () => {
  const { files, dirs } = parseIndex('<a href="?C=M">x</a><a href="../">up</a><a href="a.zip">a</a><a href="sub/">s</a><a href="//cdn.other/x.zip">o</a>', 'http://h/f/');
  assert.deepStrictEqual([...files.values()], ['a.zip']);
  assert.deepStrictEqual(dirs, ['http://h/f/sub/']);
});

test('folder download end to end: list, add all, every file arrives intact', async () => {
  const files = { 'a.bin': crypto.randomBytes(900 * 1024), 'b.bin': crypto.randomBytes(1300 * 1024) };
  const server = http.createServer((req, res) => {
    if (req.url === '/pack/') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<a href="a.bin">a</a><a href="b.bin">b</a>'); }
    const body = files[req.url.replace('/pack/', '')];
    if (!body) { res.writeHead(404); return res.end(); }
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    const s = m ? +m[1] : 0, e = m && m[2] ? +m[2] : body.length - 1;
    res.writeHead(m ? 206 : 200, { 'Content-Length': e - s + 1, ...(m ? { 'Content-Range': `bytes ${s}-${e}/${body.length}` } : {}) });
    res.end(body.subarray(s, e + 1));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const dir = tmpdir();
  const mgr = makeManager(dir);
  const list = await mgr.listFolder(`http://127.0.0.1:${server.address().port}/pack/`);
  assert.strictEqual(mgr.addMany(list.files.map((f) => ({ url: f.url, filename: f.name, dir }))), 2);
  await Promise.all(mgr.items.map((d) => waitFor(mgr, d.id, ['completed', 'error'])));
  for (const [name, body] of Object.entries(files)) assert.strictEqual(sha(fs.readFileSync(path.join(dir, name))), sha(body), name);
  await mgr.shutdown();
  server.close();
});
