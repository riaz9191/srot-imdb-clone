'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { EventEmitter } = require('events');
const { spawn, execFile } = require('child_process');
const { sanitizeFilename } = require('./util');

const YTDLP_URL = {
  win32: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
  darwin: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos',
  linux: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp',
};

function binName(base) {
  return process.platform === 'win32' ? `${base}.exe` : base;
}

function execOk(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 5000 }, (err) => resolve(!err));
  });
}

async function findBinary(name, binDir) {
  if (binDir) {
    const local = path.join(binDir, binName(name));
    if (fs.existsSync(local)) return local;
  }
  const sys = binName(name);
  if (await execOk(sys, ['--version'])) return sys;
  return null;
}

let ytdlpDownloadPromise = null;
async function ensureYtDlp(binDir) {
  const existing = await findBinary('yt-dlp', binDir);
  if (existing) return existing;
  if (!binDir) throw new Error('yt-dlp not found');
  if (ytdlpDownloadPromise) return ytdlpDownloadPromise;

  ytdlpDownloadPromise = (async () => {
    const url = YTDLP_URL[process.platform] || YTDLP_URL.linux;
    await fsp.mkdir(binDir, { recursive: true });
    const dest = path.join(binDir, binName('yt-dlp'));
    const tmp = dest + '.tmp';
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`yt-dlp download failed (HTTP ${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    await fsp.writeFile(tmp, buf);
    if (process.platform !== 'win32') await fsp.chmod(tmp, 0o755);
    await fsp.rename(tmp, dest);
    return dest;
  })();

  try {
    return await ytdlpDownloadPromise;
  } finally {
    ytdlpDownloadPromise = null;
  }
}

class YtTask extends EventEmitter {
  constructor(record, { binDir } = {}) {
    super();
    this.d = record;
    this.binDir = binDir;
    this.bytes = 0;
    this.active = new Set();
    this.proc = null;
    this.stopped = false;
  }

  stop() {
    this.stopped = true;
    if (this.proc && !this.proc.killed) {
      try { this.proc.kill(); } catch { /* ignore */ }
    }
  }

  async run() {
    const d = this.d;
    d.status = 'connecting';
    d.error = null;
    try {
      const ytdlp = await ensureYtDlp(this.binDir);
      if (this.stopped) { d.status = 'paused'; return; }

      const ffmpeg = await findBinary('ffmpeg', this.binDir);
      const fmt = d.ytmFormat || 'm4a';
      if (fmt === 'mp3' && !ffmpeg) {
        throw new Error('MP3 রূপান্তরের জন্য ffmpeg প্রয়োজন। অনুগ্রহ করে M4A ব্যবহার করুন অথবা ffmpeg ইনস্টল করুন।');
      }

      await fsp.mkdir(d.dir, { recursive: true });
      const args = [
        '--newline',
        '--no-warnings',
        '--windows-filenames',
        '--progress-template', 'download:SROT_PROG:%(progress.downloaded_bytes)s:%(progress.total_bytes)s:%(progress.total_bytes_estimate)s',
        '--print', 'after_move:SROT_FILE:%(filepath)s',
        '-o', path.join(d.dir, '%(title)s.%(ext)s'),
      ];

      // If URL points to a specific watch video, avoid downloading an entire mix/playlist.
      if (/[?&]v=/.test(d.url)) args.push('--no-playlist');

      if (fmt === 'mp4' || fmt === 'mp4-720') {
        const q = fmt === 'mp4-720'
          ? 'bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/best[height<=720][ext=mp4]/best[height<=720]/best'
          : 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best';
        if (ffmpeg) {
          args.push('--ffmpeg-location', path.dirname(ffmpeg) === '.' ? ffmpeg : path.dirname(ffmpeg));
          args.push('-f', q, '--merge-output-format', 'mp4');
        } else {
          args.push('-f', fmt === 'mp4-720' ? 'best[height<=720][ext=mp4]/best[height<=720]/best' : 'best[ext=mp4]/best');
        }
      } else if (ffmpeg) {
        args.push('--ffmpeg-location', path.dirname(ffmpeg) === '.' ? ffmpeg : path.dirname(ffmpeg));
        args.push('-f', 'bestaudio/best', '-x', '--audio-format', fmt);
      } else if (fmt === 'opus') {
        args.push('-f', 'bestaudio[ext=webm]/bestaudio');
      } else {
        args.push('-f', 'bestaudio[ext=m4a]/bestaudio');
      }
      args.push(d.url);

      await new Promise((resolve, reject) => {
        const proc = spawn(ytdlp, args, { windowsHide: true });
        this.proc = proc;
        this.active.add(proc);
        let stderr = '';
        let buf = '';

        const handleLine = (line) => {
          const s = line.trim();
          if (s.startsWith('SROT_PROG:')) {
            const [, dl, total, est] = s.split(':');
            const dlN = Number(dl);
            const totN = Number(total) || Number(est) || 0;
            if (!isNaN(dlN)) {
              this.bytes = dlN;
              d.downloadedBytes = dlN;
            }
            if (totN > 0) d.size = totN;
            d.status = 'downloading';
          } else if (s.startsWith('SROT_FILE:')) {
            const fp = s.slice('SROT_FILE:'.length).trim();
            if (fp) {
              d.filename = sanitizeFilename(path.basename(fp));
              d.dir = path.dirname(fp);
            }
          }
        };

        proc.stdout.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          const lines = buf.split(/\r?\n/);
          buf = lines.pop() || '';
          for (const l of lines) handleLine(l);
        });
        proc.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
        proc.on('error', reject);
        proc.on('close', (code) => {
          this.active.delete(proc);
          if (buf) handleLine(buf);
          if (this.stopped) {
            d.status = 'paused';
            resolve();
          } else if (code === 0) {
            d.status = 'completed';
            d.completedAt = Date.now();
            if (d.size == null && this.bytes > 0) d.size = this.bytes;
            if (d.size) d.downloadedBytes = d.size;
            resolve();
          } else {
            const msg = stderr.trim().split(/\r?\n/).pop() || `yt-dlp exited with code ${code}`;
            reject(new Error(msg));
          }
        });
      });
    } catch (e) {
      if (this.stopped) d.status = 'paused';
      else {
        d.status = 'error';
        d.error = e.message || String(e);
      }
    } finally {
      this.proc = null;
      this.emit('end');
    }
  }
}

async function listPlaylist(url, binDir) {
  const ytdlp = await ensureYtDlp(binDir);
  const raw = await new Promise((resolve, reject) => {
    execFile(ytdlp, ['--flat-playlist', '--dump-single-json', '--no-warnings', url], { maxBuffer: 20 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim().split(/\r?\n/).pop()));
      else resolve(stdout);
    });
  });
  const data = JSON.parse(raw);
  const entries = (data.entries || []).filter(Boolean).map((e) => ({
    url: e.url && /^https?:/.test(e.url) ? e.url : `https://www.youtube.com/watch?v=${e.id}`,
    title: e.title || e.id || 'Track',
    duration: e.duration || null,
  }));
  return { title: data.title || 'Playlist', entries };
}

async function convertToMp3(inputPath, binDir) {
  const ffmpeg = await findBinary('ffmpeg', binDir);
  if (!ffmpeg) throw new Error('MP3 রূপান্তরের জন্য ffmpeg প্রয়োজন।');
  const parsed = path.parse(inputPath);
  const outPath = path.join(parsed.dir, `${parsed.name}.mp3`);
  await new Promise((resolve, reject) => {
    execFile(ffmpeg, ['-y', '-i', inputPath, '-vn', '-ab', '192k', outPath], { windowsHide: true }, (err, _so, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim().split(/\r?\n/).pop()));
      else resolve();
    });
  });
  return outPath;
}

module.exports = { YtTask, ensureYtDlp, findBinary, listPlaylist, convertToMp3 };
