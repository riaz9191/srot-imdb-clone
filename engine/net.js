'use strict';
/**
 * The two transports behind every download: HTTP(S) through undici (so a single
 * switch can accept self-signed certificates, common on BDIX servers) and FTP
 * through basic-ftp (REST offsets give FTP the same multi-connection resume).
 */
const { PassThrough } = require('stream');
const { fetch: undiciFetch, Agent, ProxyAgent } = require('undici');
const ftp = require('basic-ftp');
const { pickFilename } = require('./util');

const strictAgent = new Agent({ connect: { timeout: 20000 } });
const looseAgent = new Agent({ connect: { timeout: 20000, rejectUnauthorized: false } });
let proxyAgent = null;
let proxyUrlStr = '';

function setProxy(url) {
  const next = (url || '').trim();
  if (next === proxyUrlStr) return;
  proxyUrlStr = next;
  proxyAgent = next ? new ProxyAgent(next) : null;
}

const isFtp = (url) => /^ftp:\/\//i.test(url);
const SUPPORTED = /^(https?|ftp):\/\/\S+$/i;

function httpFetch(url, opts = {}, insecure = false) {
  const dispatcher = proxyAgent || (insecure ? looseAgent : strictAgent);
  return undiciFetch(url, { redirect: 'follow', ...opts, dispatcher });
}

function ftpParts(url) {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: Number(u.port) || 21,
    user: u.username ? decodeURIComponent(u.username) : 'anonymous',
    password: u.password ? decodeURIComponent(u.password) : 'anonymous@',
    path: decodeURIComponent(u.pathname) || '/',
  };
}

async function ftpConnect(url, signal) {
  const p = ftpParts(url);
  const client = new ftp.Client(30000);
  const onAbort = () => client.close();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    await client.access({ host: p.host, port: p.port, user: p.user, password: p.password, secure: false });
  } catch (e) {
    client.close();
    signal?.removeEventListener('abort', onAbort);
    throw signal?.aborted ? Object.assign(new Error('aborted'), { name: 'AbortError' }) : e;
  }
  return { client, path: p.path, done: () => { signal?.removeEventListener('abort', onAbort); client.close(); } };
}

async function ftpProbe(url, signal) {
  const { client, path, done } = await ftpConnect(url, signal);
  try {
    let size = null;
    try { size = await client.size(path); } catch { /* server without SIZE */ }
    return { url, size, resumable: size > 0, mime: '', filename: pickFilename({ url }) };
  } finally { done(); }
}

/** Bytes of an FTP file from `start` to its end; the caller stops reading when it has enough. */
async function* ftpRange(url, start, signal) {
  const { client, path, done } = await ftpConnect(url, signal);
  const pt = new PassThrough({ highWaterMark: 1 << 20 });
  const dl = client.downloadTo(pt, path, start)
    .then(() => { if (!pt.writableEnded) pt.end(); })
    .catch((e) => pt.destroy(e));
  try {
    for await (const chunk of pt) yield chunk;
    await dl;
  } finally {
    done();
    pt.destroy();
  }
}

module.exports = { httpFetch, setProxy, isFtp, ftpConnect, ftpProbe, ftpRange, SUPPORTED };
