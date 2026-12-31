'use strict';
const { app, BrowserWindow, ipcMain, dialog, protocol, nativeImage, Menu, net, shell, session } = require('electron');
const os = require('os');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');
const { Readable } = require('stream');
const { Worker } = require('worker_threads');
const createDevice = require('./device');
const createCd = require('./cd');
const createUpdater = require('./updater');
const { spawn } = require('child_process');

const AUDIO_EXT = new Set(['.mp3', '.flac', '.m4a', '.m4b']);
const COVER_NAMES = ['cover.jpg', 'cover.png', 'folder.jpg', 'folder.png', 'front.jpg', 'front.png', 'cover.jpeg', 'folder.jpeg'];
const MIME = { '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.m4a': 'audio/mp4', '.m4b': 'audio/mp4', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
const PLAYLIST_DIR = 'Playlists';
const STATE_DIR = '.music';

protocol.registerSchemesAsPrivileged([
  { scheme: 'music', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }
]);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let win = null;
let config = { root: null, podcastFolder: 'Podcasts', audiobookFolder: 'Audiobooks' };
let index = { root: null, tracks: {}, coverDirs: [] };   // disposable cache, rebuilt from the files at any time

const userFile = (name) => path.join(app.getPath('userData'), name);
const artCacheDir = () => path.join(app.getPath('userData'), 'art-cache');

async function readJson(file, fallback) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return fallback; }
}
const jsonQueue = new Map();   // one save at a time per file, so quick changes never collide
function writeJson(file, data) {
  const run = (jsonQueue.get(file) || Promise.resolve()).catch(() => {}).then(() => writeJsonNow(file, data));
  jsonQueue.set(file, run); return run;
}
async function writeJsonNow(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(data));
  await fsp.rename(tmp, file);
}

/* Files Music keeps inside the library (.music). A damaged file is set aside as "<name>.damaged" before anything
   new is written, and if the drive drops out, the last known content is used instead of starting from nothing. */
const lastGood = new Map(), unread = new Set();
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const rootThere = () => !!config.root && fs.existsSync(config.root);
async function readLib(file, fallback, valid = isObj) {
  await (jsonQueue.get(file) || Promise.resolve()).catch(() => {});       // a save that is still on its way counts
  const known = () => (lastGood.has(file) ? JSON.parse(lastGood.get(file)) : fallback);
  let text;
  try { text = await fsp.readFile(file, 'utf8'); }
  catch (e) { if (!lastGood.has(file) && (e.code !== 'ENOENT' || !rootThere())) unread.add(file); return known(); }
  try { const v = JSON.parse(text); if (!valid(v)) throw new Error('shape'); lastGood.set(file, text); unread.delete(file); return v; }
  catch { await fsp.copyFile(file, file + '.damaged').catch(() => {}); return known(); }
}
async function writeLib(file, data) {
  lastGood.set(file, JSON.stringify(data));
  if (!rootThere()) return false;                                          // never build a stand-in folder for a missing drive
  if (unread.has(file)) { try { await fsp.copyFile(file, file + '.damaged'); } catch (e) { if (e.code !== 'ENOENT') return false; } unread.delete(file); }
  try { await writeJson(file, data); return true; } catch { return false; }
}

/* ---------- paths ---------- */
const relTo = (root, abs) => path.relative(root, abs).split(path.sep).join('/');
const toRel = (abs) => relTo(config.root, abs);
function toAbs(rel) {
  if (!config.root) throw new Error('No library folder selected');
  const abs = path.resolve(config.root, rel);
  const root = path.resolve(config.root);
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error('Path outside library');
  return abs;
}

/* ---------- tag work runs in worker threads, so a slow save never freezes the window ---------- */
function tagWorker() {
  let worker = null, seq = 0; const pending = new Map();
  const start = () => {
    worker = new Worker(path.join(__dirname, 'tagworker.js'));
    worker.on('message', (m) => { const p = pending.get(m.id); if (!p) return; pending.delete(m.id); m.error ? p.reject(new Error(m.error)) : p.resolve(m.result); });
    const mine = worker, dead = (e) => { if (worker !== mine) return; for (const p of pending.values()) p.reject(e instanceof Error ? e : new Error('Tag worker stopped')); pending.clear(); worker = null; };
    worker.on('error', dead); worker.on('exit', dead);
  };
  return (op, ...args) => new Promise((resolve, reject) => { if (!worker) start(); const id = ++seq; pending.set(id, { resolve, reject }); worker.postMessage({ id, op, args }); });
}
const tagRead = tagWorker();    // quick jobs: reading tags, covers, device copies
const tagWrite = tagWorker();   // saving into library files, which can be slow on a network drive

/* ---------- reading tags ---------- */
function kindOf(rel, genre) {
  const top = rel.split('/')[0].toLowerCase();
  const g = (genre || '').toLowerCase();
  if (config.podcastFolder && top === config.podcastFolder.toLowerCase()) return 'podcast';
  if (config.audiobookFolder && top === config.audiobookFolder.toLowerCase()) return 'audiobook';
  if (g === 'podcast') return 'podcast';
  if (g === 'audiobook' || g === 'audiobooks' || g === 'hörbuch') return 'audiobook';
  return 'music';
}

/* Audiobooks: a book is often one big file with no album tag, or a folder of chapters.
   Work out book title and author once, here, so the library, the fix-up cards and the device sync all agree.
   Tags win. Without tags: folders (Author/Book or "Author - Book"), then the title or file name. */
const BOOK_NOISE = /\s*[\[(]?\b(unabridged|abridged|full audiobook|audiobook|audio book|hörbuch|hoerbuch|ungekürzt|ungekuerzt)\b[\])]?/gi;
const tidyName = (v) => String(v || '').replace(/\.(mp3|m4a|m4b|flac)$/i, '').replace(/_/g, ' ').replace(BOOK_NOISE, '').replace(/\s{2,}/g, ' ').replace(/^[\s\-–:.]+|[\s\-–:.]+$/g, '').trim();
function bookGuess(t) {
  const parts = t.path.split('/');
  const inKind = config.audiobookFolder && parts[0].toLowerCase() === config.audiobookFolder.toLowerCase();
  const dirs = parts.slice(inKind ? 1 : 0, -1);
  const split = (v) => { const m = /^(.+?)\s+[-–]\s+(.+)$/.exec(v); if (m) return { author: m[1].trim(), book: m[2].trim() }; const by = /^(.+?)\s+by\s+(.+)$/i.exec(v); return by ? { book: by[1].trim(), author: by[2].trim() } : { book: v, author: '' }; };
  if (dirs.length >= 2) return { author: tidyName(dirs[dirs.length - 2]), book: tidyName(dirs[dirs.length - 1]) };
  if (dirs.length === 1 && inKind) return split(tidyName(dirs[0]));
  return split(tidyName(t.title));                      // a single file directly in the Audiobooks folder is its own book
}
function decorate(t) {
  t.kind = kindOf(t.path, t.genre);
  if (t.kind === 'audiobook') { const g = bookGuess(t); t.book = t.album || g.book || 'Unknown book'; t.author = t.albumArtist || t.artist || g.author || ''; }
  else { delete t.book; delete t.author; }
  return t;
}

async function readTrack(abs, rel, st) {
  const t = await tagRead('read', abs, rel, st.mtimeMs, st.size);
  return decorate(t);
}

async function walk(root, dir, out, covers, failed) {
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch (e) { if (e.code !== 'ENOENT' || dir === root) failed.push(relTo(root, dir)); return 0; }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name.startsWith('@') || e.name === '#recycle') continue;
    const abs = path.join(dir, e.name);
    if (e.isFile() && COVER_NAMES.includes(e.name.toLowerCase())) covers.add(relTo(root, dir));
    if (e.isDirectory()) await walk(root, abs, out, covers, failed);
    else if (e.isFile() && AUDIO_EXT.has(path.extname(e.name).toLowerCase())) out.push(abs);
  }
  return entries.length;
}

/* One scan at a time. Asking again while one runs waits for it. A scan of a library that is no longer selected stops.
   What is saved or deleted while a scan runs is noted in "touched" and wins over what the scan saw before. */
let scanRun = null, indexComplete = false;
const touched = new Map();
const setTrack = (rel, t) => { index.tracks[rel] = t; if (scanRun) touched.set(rel, t); };
const dropTrack = (rel) => { delete index.tracks[rel]; if (scanRun) touched.set(rel, null); };
function scan() {
  if (!config.root) return Promise.resolve(false);
  if (scanRun) return scanRun.root === config.root ? scanRun.done : scanRun.done.catch(() => {}).then(scan);
  const run = { root: config.root }; scanRun = run; touched.clear();
  run.done = scanNow(run.root).finally(() => { scanRun = null; });
  return run.done;
}
async function scanNow(root) {
  const send = (p) => win && !win.isDestroyed() && win.webContents.send('scan:progress', p);
  send({ phase: 'listing', done: 0, total: 0 });
  const files = [], covers = new Set(), failed = [];
  const top = await walk(root, root, files, covers, failed);
  if (config.root !== root) return false;
  let old = index.root === root ? index.tracks : {}, oldCovers = index.coverDirs || [];
  if (!Object.keys(old).length) { const kept = goodIndex(await readJson(userFile('index-cache.json'), null)); if (kept.root === root) { old = kept.tracks; oldCovers = kept.coverDirs; } }
  // a folder that is missing, or suddenly completely empty, is a drive that dropped out and not a cleared library
  if (failed.includes('') || (!top && Object.keys(old).length)) { send({ phase: 'offline' }); return false; }
  const next = {};
  let done = 0, changed = 0;
  for (const abs of files) {
    if (config.root !== root) return false;
    const rel = relTo(root, abs), prev = old[rel];
    let st;
    try { st = await fsp.stat(abs); } catch (e) { if (prev && e.code !== 'ENOENT') next[rel] = prev; continue; }
    if (prev && !prev.error && prev.mtime === st.mtimeMs && prev.size === st.size) {
      decorate(prev);
      next[rel] = prev;
    } else {
      next[rel] = await readTrack(abs, rel, st);
      changed++;
    }
    if (++done % 25 === 0) {
      send({ phase: 'reading', done, total: files.length });
      await new Promise((r) => setImmediate(r));
    }
  }
  if (config.root !== root) return false;
  for (const d of failed) {                                                // subfolders that could not be read keep what was known
    for (const [rel, t] of Object.entries(old)) if (rel.startsWith(d + '/')) next[rel] = t;
    for (const c of oldCovers) if (c === d || c.startsWith(d + '/')) covers.add(c);
  }
  for (const [rel, t] of touched) if (t) next[rel] = t; else delete next[rel];
  index = { root, tracks: next, coverDirs: [...covers] }; indexComplete = true;
  await writeJson(userFile('index-cache.json'), index);
  send({ phase: 'done', done: files.length, total: files.length, changed });
  return true;
}

/* ---------- writing tags ---------- */
async function writeTags(rels, fields, cover) {
  const results = [], moves = new Map();
  for (const rel of rels) {
    try {
      const abs = toAbs(rel);
      await tagWrite('write', abs, fields, cover);
      if (cover) await compact(abs);
      const was = index.tracks[rel] && !index.tracks[rel].error ? device.keyOf(index.tracks[rel]) : null;
      setTrack(rel, await readTrack(abs, rel, await fsp.stat(abs)));
      const now = device.keyOf(index.tracks[rel]);
      if (was && was[0] === now[0] && was[1] !== now[1]) moves.set(was.join('|') + '|' + now[1], [was[0], was[1], now[1]]);
      results.push({ path: rel, ok: true, track: index.tracks[rel] });
    } catch (e) {
      results.push({ path: rel, ok: false, error: String(e.message || e) });
    }
  }
  if (moves.size) {
    const left = new Set(Object.values(index.tracks).map((t) => device.keyOf(t).join('|')));
    await device.renamed([...moves.values()].map(([l, a, b]) => [l, a, b, !left.has(l + '|' + a)])).catch(() => {});
  }
  await writeJson(userFile('index-cache.json'), index);
  return results;
}

/* ---------- artwork ---------- */
async function artFor(rel, size) {
  const abs = toAbs(rel);
  const st = await fsp.stat(abs);
  const key = crypto.createHash('sha1').update(`${rel}|${st.mtimeMs}|${size}`).digest('hex');
  const cached = path.join(artCacheDir(), key + '.jpg');
  try { return await fsp.readFile(cached); } catch {}
  let raw = null;
  try { const bytes = await tagRead('pic', abs); if (bytes) raw = Buffer.from(bytes); } catch {}
  if (!raw) {
    const dir = path.dirname(abs);
    let names = [];
    try { names = await fsp.readdir(dir); } catch {}
    const hit = names.find((n) => COVER_NAMES.includes(n.toLowerCase()));
    if (hit) raw = await fsp.readFile(path.join(dir, hit));
  }
  if (!raw) return null;
  let img = nativeImage.createFromBuffer(raw);
  if (img.isEmpty()) return null;
  const s = img.getSize();
  if (Math.max(s.width, s.height) > size) {
    img = s.width >= s.height ? img.resize({ width: size, quality: 'best' }) : img.resize({ height: size, quality: 'best' });
  }
  const out = img.toJPEG(88);
  await fsp.mkdir(artCacheDir(), { recursive: true });
  await fsp.writeFile(cached, out);
  return out;
}

/* ---------- give back the space a smaller or removed cover leaves behind ----------
   Tag writers keep the old tag size as empty padding. These two functions rewrite the file
   without that padding. They only act on layouts they fully understand and otherwise do nothing. */
const KEEP_PAD = 1024, MIN_GAIN = 64 * 1024;
async function pipeRest(src, from, out) {
  await new Promise((resolve, reject) => {
    const rs = fs.createReadStream(src, { start: from });
    rs.on('error', reject); out.on('error', reject); out.on('finish', resolve);
    rs.pipe(out);
  });
}
async function replaceWith(abs, build) {
  const tmp = path.join(path.dirname(abs), '.music-tmp-' + path.basename(abs));
  try {
    const out = fs.createWriteStream(tmp);
    await build(out);
    const st = await fsp.stat(abs);
    await fsp.chmod(tmp, st.mode & 0o777).catch(() => {});
    await fsp.rename(tmp, abs);
    await fsp.utimes(abs, new Date(), new Date()).catch(() => {});
    return st.size - (await fsp.stat(abs)).size;
  } catch (e) { await fsp.rm(tmp, { force: true }); throw e; }
}
async function compactMp3(abs) {
  const fh = await fsp.open(abs, 'r');
  let head, tag, size;
  try {
    head = Buffer.alloc(10); await fh.read(head, 0, 10, 0);
    if (head.toString('latin1', 0, 3) !== 'ID3' || (head[3] !== 3 && head[3] !== 4) || head[5] !== 0) return 0;   // flags set: leave alone
    size = ((head[6] & 0x7f) << 21) | ((head[7] & 0x7f) << 14) | ((head[8] & 0x7f) << 7) | (head[9] & 0x7f);
    tag = Buffer.alloc(size); if ((await fh.read(tag, 0, size, 10)).bytesRead < size) return 0;   // cut-off file: leave alone
  } finally { await fh.close(); }
  let end = 0;
  while (end + 10 <= size && tag[end] !== 0) {                       // walk the frames to find where padding starts
    if (!/^[A-Z0-9]{4}$/.test(tag.toString('latin1', end, end + 4))) return 0;
    const len = head[3] === 4 ? ((tag[end + 4] & 0x7f) << 21) | ((tag[end + 5] & 0x7f) << 14) | ((tag[end + 6] & 0x7f) << 7) | (tag[end + 7] & 0x7f) : tag.readUInt32BE(end + 4);
    if (end + 10 + len > size) return 0;
    end += 10 + len;
  }
  for (let i = end; i < size; i++) if (tag[i] !== 0) return 0;       // anything but zeros after the frames: leave alone
  const newSize = end + KEEP_PAD;
  if (size - newSize < MIN_GAIN) return 0;
  const h2 = Buffer.from(head); h2[6] = (newSize >> 21) & 0x7f; h2[7] = (newSize >> 14) & 0x7f; h2[8] = (newSize >> 7) & 0x7f; h2[9] = newSize & 0x7f;
  return replaceWith(abs, async (out) => { out.write(h2); out.write(tag.subarray(0, end)); out.write(Buffer.alloc(KEEP_PAD)); await pipeRest(abs, 10 + size, out); });
}
async function compactFlac(abs) {
  const fh = await fsp.open(abs, 'r');
  const blocks = []; let pos = 4, pad = 0;
  try {
    const magic = Buffer.alloc(4); await fh.read(magic, 0, 4, 0);
    if (magic.toString('latin1') !== 'fLaC') return 0;
    for (let last = false; !last;) {
      const bh = Buffer.alloc(4); const r = await fh.read(bh, 0, 4, pos); if (r.bytesRead < 4) return 0;
      last = (bh[0] & 0x80) !== 0; const type = bh[0] & 0x7f, len = bh.readUIntBE(1, 3);
      if (type === 1) pad += len;
      else { const data = Buffer.alloc(len); const d = await fh.read(data, 0, len, pos + 4); if (d.bytesRead < len) return 0; blocks.push({ type, data }); }
      pos += 4 + len;
    }
  } finally { await fh.close(); }
  if (pad - KEEP_PAD < MIN_GAIN || !blocks.length || blocks[0].type !== 0) return 0;
  return replaceWith(abs, async (out) => {
    out.write(Buffer.from('fLaC', 'latin1'));
    for (const b of blocks) { const bh = Buffer.alloc(4); bh[0] = b.type; bh.writeUIntBE(b.data.length, 1, 3); out.write(bh); out.write(b.data); }
    const ph = Buffer.alloc(4); ph[0] = 0x80 | 1; ph.writeUIntBE(KEEP_PAD, 1, 3); out.write(ph); out.write(Buffer.alloc(KEEP_PAD));
    await pipeRest(abs, pos, out);
  });
}
async function compact(abs) {
  try { const ext = path.extname(abs).toLowerCase(); return ext === '.mp3' ? await compactMp3(abs) : ext === '.flac' ? await compactFlac(abs) : 0; } catch { return 0; }
}

/* ---------- shrink oversized embedded covers (JPEG, max 1000 px, quality 85) ---------- */
const COVER_BIG = 350 * 1024, coverMax = () => config.coverMax || 1000;
function shrinkImage(raw) {
  let img = nativeImage.createFromBuffer(raw);
  if (img.isEmpty()) return null;                       // not JPEG or PNG: leave it alone
  const sz = img.getSize();
  const big = Math.max(sz.width, sz.height) > coverMax();
  if (!big && raw.length <= COVER_BIG) return null;
  if (big) img = sz.width >= sz.height ? img.resize({ width: coverMax(), quality: 'best' }) : img.resize({ height: coverMax(), quality: 'best' });
  const out = img.toJPEG(85);
  return out.length < raw.length * 0.8 ? out : null;    // only worth it if clearly smaller
}
let coverBusy = false, coverRun = null, quitting = false;
async function coverPass(apply) {
  if (coverBusy) throw new Error('Already running');
  coverBusy = true;
  const send = (p) => win && !win.isDestroyed() && win.webContents.send('covers:progress', p);
  const list = Object.values(index.tracks).filter((t) => t.hasArt && !t.error && (t.format === 'mp3' || t.format === 'flac')).sort((a, b) => a.path.localeCompare(b.path));
  const cache = new Map();
  const result = { files: 0, saved: 0, failed: 0, checked: list.length };
  const tmp = path.join(os.tmpdir(), `music-shrink-${process.pid}.jpg`);
  try {
    let done = 0;
    for (const t of list) {
      if (quitting) break;
      if (done++ % 5 === 0) { send({ done, total: list.length, apply }); await new Promise((r) => setImmediate(r)); }
      const abs = toAbs(t.path);
      try {
        const bytes = await tagRead('pic', abs);
        if (!bytes) continue;
        const raw = Buffer.from(bytes);
        const key = crypto.createHash('sha1').update(raw).digest('hex');
        let out = cache.get(key);
        if (out === undefined) { out = shrinkImage(raw); cache.set(key, out); if (cache.size > 6) cache.delete(cache.keys().next().value); }
        if (!out) continue;
        if (apply) {
          await fsp.writeFile(tmp, out);
          const before = (await fsp.stat(abs)).size;
          await tagWrite('replacePic', abs, tmp);
          await compact(abs);
          const st = await fsp.stat(abs);
          setTrack(t.path, await readTrack(abs, t.path, st));
          result.saved += Math.max(0, before - st.size);
        } else result.saved += raw.length - out.length;
        result.files++;
      } catch { result.failed++; }
    }
    if (apply) await writeJson(userFile('index-cache.json'), index);
    return result;
  } finally { coverBusy = false; await fsp.rm(tmp, { force: true }); }
}

/* ---------- playlists: plain .m3u8 files inside the library ---------- */
const plDir = () => path.join(config.root, PLAYLIST_DIR);
const safeName = (n) => String(n).replace(/[\/\\:*?"<>|]/g, '').trim().slice(0, 80);

const WEB = /^[a-z][a-z0-9+.-]+:\/\//i;
async function listPlaylists() {
  if (!config.root) return [];
  let names = [];
  try { names = await fsp.readdir(plDir()); } catch { return []; }
  const out = [];
  for (const n of names.sort((a, b) => a.localeCompare(b))) {
    const ext = path.extname(n).toLowerCase();
    if (ext !== '.m3u8' && ext !== '.m3u') continue;
    const bytes = await fsp.readFile(path.join(plDir(), n)).catch(() => Buffer.alloc(0));
    let text; try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = bytes.toString('latin1'); }   // old .m3u files are often Latin-1
    const items = [];
    for (let line of text.split(/\r?\n/)) {
      line = line.replace(/^﻿/, '').trim();
      if (!line || line.startsWith('#')) continue;
      if (WEB.test(line)) { items.push(line); continue; }
      const abs = path.resolve(plDir(), line.replace(/\\/g, '/'));
      items.push(toRel(abs));
    }
    out.push({ name: path.basename(n, ext), file: n, items });
  }
  return out;
}

async function savePlaylist(name, items, file) {
  name = safeName(name);
  if (!name) throw new Error('Playlist needs a name');
  await fsp.mkdir(plDir(), { recursive: true });
  const target = path.join(plDir(), name + '.m3u8');
  const old = file ? path.join(plDir(), path.basename(file)) : null, same = !!old && old.toLowerCase() === target.toLowerCase();
  if (target !== old && !same && fs.existsSync(target)) throw new Error('A playlist with that name already exists');
  const lines = ['#EXTM3U'];
  for (const rel of items) {
    const t = index.tracks[rel];
    if (t) lines.push(`#EXTINF:${t.duration || -1},${t.artist ? t.artist + ' - ' : ''}${t.title}`.replace(/[\r\n]+/g, ' '));
    lines.push(WEB.test(rel) ? rel : path.relative(plDir(), path.resolve(config.root, rel)).split(path.sep).join('/'));
  }
  const tmp = path.join(plDir(), `.music-tmp-${process.pid}-${Date.now()}`);
  try {
    await fsp.writeFile(tmp, lines.join('\n') + '\n', 'utf8');
    if (old && old !== target && same) await fsp.rm(old, { force: true });   // "mix" to "Mix": network drives see one file, so the old one goes first
    await fsp.rename(tmp, target);
  } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
  if (old && !same) await fsp.rm(old, { force: true });
  if (old && old !== target) await device.renamed([['playlists', path.basename(old), path.basename(target), true]]).catch(() => {});
  return listPlaylists();
}

/* ---------- small per-library state (resume positions) kept next to the files ---------- */
const stateFile = () => path.join(config.root, STATE_DIR, 'state.json');

/* ---------- artist pictures and fix-up list, kept inside the library ---------- */
const artistDir = () => path.join(config.root, STATE_DIR, 'artists');
const artistKey = (name) => safeName(name).toLowerCase();
async function artistImages() {
  const out = {};
  if (!config.root) return out;
  let names = [];
  try { names = await fsp.readdir(artistDir()); } catch { return out; }
  for (const n of names) if (n.endsWith('.jpg')) { try { out[n.slice(0, -4)] = (await fsp.stat(path.join(artistDir(), n))).mtimeMs; } catch {} }
  return out;
}
function checkedJpeg(bytes) {
  const buf = Buffer.from(bytes);
  if (buf.length < 100 || buf.length > 25 * 1024 * 1024) throw new Error('That image is too large or empty');
  if (nativeImage.createFromBuffer(buf).isEmpty()) throw new Error('That is not a usable image');
  return buf;
}
const todoFile = () => path.join(config.root, STATE_DIR, 'todo.json');

/* ---------- protocol ---------- */
async function serveFile(request, abs) {
  const st = await fsp.stat(abs);
  const type = MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
  const range = request.headers.get('range');
  const m = range && /bytes=(\d*)-(\d*)/.exec(range);
  if (m) {
    let start = m[1] ? parseInt(m[1], 10) : 0;
    let end = m[2] ? parseInt(m[2], 10) : st.size - 1;
    if (!m[1] && m[2]) { start = Math.max(0, st.size - parseInt(m[2], 10)); end = st.size - 1; }
    end = Math.min(end, st.size - 1);
    if (start > end || start >= st.size) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${st.size}` } });
    }
    return new Response(Readable.toWeb(fs.createReadStream(abs, { start, end })), {
      status: 206,
      headers: { 'Content-Type': type, 'Access-Control-Allow-Origin': '*', 'Accept-Ranges': 'bytes', 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${st.size}` }
    });
  }
  return new Response(Readable.toWeb(fs.createReadStream(abs)), {
    status: 200, headers: { 'Content-Type': type, 'Access-Control-Allow-Origin': '*', 'Accept-Ranges': 'bytes', 'Content-Length': String(st.size) }
  });
}

function registerProtocol() {
  protocol.handle('music', async (request) => {
    try {
      const url = new URL(request.url);
      const rel = decodeURIComponent(url.pathname.replace(/^\//, ''));
      if (url.hostname === 'media') return await serveFile(request, toAbs(rel));
      if (url.hostname === 'artist') return await serveFile(request, path.join(artistDir(), path.basename(rel) + '.jpg'));
      if (url.hostname === 'art') {
        const size = Math.min(1200, parseInt(url.searchParams.get('s'), 10) || 320);
        const buf = await artFor(rel, size);
        if (!buf) return new Response(null, { status: 404 });
        return new Response(buf, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=3600', 'Access-Control-Allow-Origin': '*' } });
      }
      return new Response(null, { status: 404 });
    } catch (e) {
      return new Response(String(e.message || e), { status: 404 });
    }
  });
}

/* ---------- ipc ---------- */
const snapshot = async () => ({
  root: config.root, podcastFolder: config.podcastFolder, audiobookFolder: config.audiobookFolder, coverMax: config.coverMax || 1000,
  tracks: Object.values(index.tracks), playlists: await listPlaylists(), coverDirs: index.coverDirs || [], artistImages: await artistImages(),
  todo: config.root ? await readLib(todoFile(), { dismissed: [] }) : { dismissed: [] },
  replace: config.root ? await readLib(replaceFile(), [], Array.isArray) : [],
  state: config.root ? await readLib(stateFile(), { positions: {} }) : { positions: {} }
});

const device = createDevice({
  root: () => config.root, tracks: () => index.tracks, toAbs: (rel) => toAbs(rel), tag: (...a) => tagRead(...a),
  settled: async () => { if (!indexComplete) await scan().catch(() => {}); return indexComplete; },
  playlists: () => listPlaylists(), state: () => readLib(stateFile(), { positions: {} }), readLib, writeLib, stateDir: STATE_DIR,
  send: (ch, p) => win && !win.isDestroyed() && win.webContents.send(ch, p)
});

const cd = createCd({
  root: () => config.root, audiobookFolder: () => config.audiobookFolder || 'Audiobooks',
  send: (ch, p) => win && !win.isDestroyed() && win.webContents.send(ch, p),
  fetch: (url, opts) => net.fetch(url, opts), tagWrite: (...a) => tagWrite(...a),
  addToIndex: async (rel) => { const abs = toAbs(rel); setTrack(rel, await readTrack(abs, rel, await fsp.stat(abs))); },
  saveIndex: () => writeJson(userFile('index-cache.json'), index)
});
const replaceFile = () => path.join(config.root, STATE_DIR, 'replace.json');

/* Delete library files. The trash is tried first. Where the folder has no trash (typical for network
   drives) nothing is removed until the user confirms a permanent delete. */
async function deleteFiles(rels, permanent) {
  const out = { deleted: [], needPermanent: [], failed: [] };
  for (const rel of rels) {
    let abs; try { abs = toAbs(rel); if (!AUDIO_EXT.has(path.extname(abs).toLowerCase())) throw new Error('Not an audio file'); } catch { out.failed.push(rel); continue; }
    try {
      if (permanent) await fsp.rm(abs);
      else { try { await shell.trashItem(abs); } catch { out.needPermanent.push(rel); continue; } }
      dropTrack(rel); out.deleted.push(rel);
      for (let dir = path.dirname(abs); path.resolve(dir) !== path.resolve(config.root); dir = path.dirname(dir)) { try { await fsp.rmdir(dir); } catch { break; } }   // tidy folders that are now empty
    } catch (e) { if (e.code === 'ENOENT') { dropTrack(rel); out.deleted.push(rel); } else out.failed.push(rel); }
  }
  await writeJson(userFile('index-cache.json'), index);
  return out;
}

function registerIpc() {
  ipcMain.handle('cd:get', () => cd.get());
  ipcMain.handle('cd:recheck', () => cd.recheck());
  ipcMain.handle('cd:lookup', () => cd.lookup());
  ipcMain.handle('cd:cover', (_e, mbid) => cd.cover(mbid));
  ipcMain.handle('cd:rip', (_e, req) => cd.rip(req));
  ipcMain.handle('cd:cancel', () => cd.cancel());
  ipcMain.handle('cd:eject', () => cd.eject());
  ipcMain.handle('files:delete', (_e, rels, permanent) => deleteFiles(rels, !!permanent));
  ipcMain.handle('replace:save', (_e, list) => (config.root ? writeLib(replaceFile(), list) : true));
  ipcMain.handle('web:search', (_e, q) => shell.openExternal('https://duckduckgo.com/?q=' + encodeURIComponent(String(q).slice(0, 200))));
  ipcMain.handle('dev:get', () => device.get());
  ipcMain.handle('dev:save', (_e, cfg) => device.save(cfg));
  ipcMain.handle('dev:plan', () => device.plan());
  ipcMain.handle('dev:sync', () => device.sync());
  ipcMain.handle('dev:cancel', () => device.cancel());
  ipcMain.handle('dev:macJunk', () => device.macJunk());
  ipcMain.handle('dev:cleanMac', () => device.cleanMac());
  ipcMain.handle('dev:choose', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose the player (its top-level folder)', properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('lib:get', snapshot);
  ipcMain.handle('lib:choose', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose your music folder', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    config.root = r.filePaths[0];
    await writeJson(userFile('config.json'), config);
    if (index.root !== config.root) { index = { root: config.root, tracks: {}, coverDirs: [] }; indexComplete = false; }
    await scan();
    return snapshot();
  });
  ipcMain.handle('lib:rescan', async () => { await scan(); return snapshot(); });
  /* settings that belong to the app itself; how it looks is kept by the window */
  const cacheSize = async () => { let n = 0; try { for (const f of await fsp.readdir(artCacheDir())) n += (await fsp.stat(path.join(artCacheDir(), f))).size; } catch {} return n; };
  ipcMain.handle('cfg:get', async () => ({ version: app.getVersion(), systemFrame: !!config.systemFrame, frameNow: startedWithFrame, cacheBytes: await cacheSize() }));
  ipcMain.handle('cfg:set', async (_e, patch) => {
    const folder = (v) => String(v || '').replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 80);
    if ('podcastFolder' in patch) config.podcastFolder = folder(patch.podcastFolder) || 'Podcasts';
    if ('audiobookFolder' in patch) config.audiobookFolder = folder(patch.audiobookFolder) || 'Audiobooks';
    if ('coverMax' in patch && [600, 1000, 1400].includes(patch.coverMax)) config.coverMax = patch.coverMax;
    if ('autoUpdate' in patch) config.autoUpdate = !!patch.autoUpdate;
    if ('systemFrame' in patch) config.systemFrame = !!patch.systemFrame;
    if ('bg' in patch && /^#[0-9a-f]{6}$/i.test(patch.bg)) { config.bg = patch.bg; win.setBackgroundColor(patch.bg); }
    await writeJson(userFile('config.json'), config);
    if ('podcastFolder' in patch || 'audiobookFolder' in patch) for (const t of Object.values(index.tracks)) decorate(t);
    return snapshot();
  });
  ipcMain.handle('cache:clear', async () => { await fsp.rm(artCacheDir(), { recursive: true, force: true }); return cacheSize(); });
  ipcMain.handle('app:restart', () => { startAgain = true; win.close(); });      // an update that is ready is put in place on the way
  ipcMain.handle('update:state', () => ({ ...updater.state(), auto: config.autoUpdate !== false }));
  ipcMain.handle('update:check', () => updater.check());
  ipcMain.handle('update:page', () => shell.openExternal(updater.state().page));
  ipcMain.handle('update:source', () => shell.openExternal('https://github.com/stephankirchhoff/music'));
  ipcMain.handle('art:data', async (_e, rel) => { const buf = await artFor(rel, 512).catch(() => null); return buf ? 'data:image/jpeg;base64,' + buf.toString('base64') : null; });
  ipcMain.handle('covers:scan', () => coverPass(false));
  ipcMain.handle('covers:shrink', () => (coverRun = coverPass(true)));
  ipcMain.handle('cover:set', async (_e, rels, bytes) => {
    const tmp = path.join(os.tmpdir(), `music-cover-${process.pid}-${Date.now()}.jpg`);
    await fsp.writeFile(tmp, checkedJpeg(bytes));
    try { return await writeTags(rels, {}, tmp); } finally { await fsp.rm(tmp, { force: true }); }
  });
  ipcMain.handle('artist:setImage', async (_e, name, bytes) => {
    await fsp.mkdir(artistDir(), { recursive: true });
    await fsp.writeFile(path.join(artistDir(), artistKey(name) + '.jpg'), checkedJpeg(bytes));
    return artistImages();
  });
  ipcMain.handle('img:read', async (_e, file) => new Uint8Array(await fsp.readFile(file)));
  ipcMain.handle('img:fetch', async (_e, url) => {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('Only web links work here');
    const res = await net.fetch(u.href, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error('Could not load that image (' + res.status + ')');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 25 * 1024 * 1024) throw new Error('That image is too large');
    return new Uint8Array(buf);
  });
  ipcMain.handle('web:imageSearch', (_e, q) => shell.openExternal('https://duckduckgo.com/?iax=images&ia=images&q=' + encodeURIComponent(String(q).slice(0, 200))));
  ipcMain.handle('todo:save', (_e, todo) => (config.root ? writeLib(todoFile(), todo) : true));
  ipcMain.handle('tags:write', (_e, rels, fields, cover) => writeTags(rels, fields || {}, cover || null));
  ipcMain.handle('dialog:image', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Choose cover image', properties: ['openFile'], filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png'] }] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('pl:save', (_e, name, items, file) => savePlaylist(name, items, file));
  ipcMain.handle('pl:delete', async (_e, file) => {
    await fsp.rm(path.join(plDir(), path.basename(file)), { force: true });
    return listPlaylists();
  });
  ipcMain.handle('state:save', (_e, state) => (config.root ? writeLib(stateFile(), state) : true));
}

/* Opens Music again once this process is really gone. Electron's own relaunch does not survive an AppImage being replaced. */
let startAgain = false;
function openAgain() {
  const cmd = process.env.APPIMAGE ? [process.env.APPIMAGE] : app.isPackaged ? [process.execPath] : [process.execPath, app.getAppPath()];
  spawn('/bin/sh', ['-c', 'pid=$1; shift; n=0; while kill -0 "$pid" 2>/dev/null && [ $n -lt 600 ]; do sleep 0.1; n=$((n+1)); done; exec "$@"', 'sh', String(process.pid), ...cmd], { detached: true, stdio: 'ignore', cwd: os.homedir() }).unref();
}
const updater = createUpdater({ isAuto: () => config.autoUpdate !== false, send: (s) => win && !win.isDestroyed() && win.webContents.send('update:state', { ...s, auto: config.autoUpdate !== false }) });

/* config and cache may be damaged or from a crash: take only what makes sense, the rest is rebuilt */
function goodConfig(c) {
  const out = isObj(c) ? { ...c } : {};
  if (typeof out.root !== 'string') out.root = null;
  for (const [k, v] of [['podcastFolder', 'Podcasts'], ['audiobookFolder', 'Audiobooks']]) if (typeof out[k] !== 'string' || !out[k]) out[k] = v;
  if (![600, 1000, 1400].includes(out.coverMax)) delete out.coverMax;
  if (typeof out.bg !== 'string' || !/^#[0-9a-f]{6}$/i.test(out.bg)) delete out.bg;
  return out;
}
function goodIndex(ix) {
  const tracks = {};
  if (isObj(ix) && isObj(ix.tracks)) for (const [rel, t] of Object.entries(ix.tracks)) if (isObj(t) && t.path === rel && typeof t.title === 'string') tracks[rel] = t;
  return { root: isObj(ix) && typeof ix.root === 'string' ? ix.root : null, tracks, coverDirs: isObj(ix) && Array.isArray(ix.coverDirs) ? ix.coverDirs : [] };
}

/* ---------- window ---------- */
let startedWithFrame = false;
async function createWindow() {
  startedWithFrame = !!(process.env.MUSIC_SYSTEM_FRAME || config.systemFrame);
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 900, minHeight: 560,
    backgroundColor: config.bg || '#111214', title: 'Music', icon: path.join(__dirname, 'assets', 'icon.png'), autoHideMenuBar: true, frame: startedWithFrame,   // Settings, or MUSIC_SYSTEM_FRAME=1, bring the normal system title bar back
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  Menu.setApplicationMenu(null);
  // closing asks the window first, so running saves can finish. A second try after 8 s always closes.
  let allowClose = false;
  win.on('close', (e) => {
    if (allowClose) return;
    e.preventDefault(); win.webContents.send('app:wantClose');
  });
  ipcMain.handle('app:quit', async () => {   // small saves and the cover being written get to finish first
    quitting = true;
    await Promise.race([Promise.allSettled([coverRun, ...jsonQueue.values()]), new Promise((r) => setTimeout(r, 120000))]);
    if (startAgain) openAgain();
    allowClose = true; if (!win.isDestroyed()) win.close();
  });
  // custom window header: its buttons talk to the real window here
  ipcMain.handle('win:minimize', () => win.minimize());
  ipcMain.handle('win:maximize', () => { win.isMaximized() ? win.unmaximize() : win.maximize(); return win.isMaximized(); });
  ipcMain.handle('win:close', () => win.close());
  const sendState = () => win.webContents.send('win:state', { maximized: win.isMaximized(), focused: win.isFocused() });
  for (const ev of ['maximize', 'unmaximize', 'focus', 'blur', 'restore']) win.on(ev, sendState);
  win.webContents.on('render-process-gone', () => { allowClose = true; });   // never trap the user behind a broken window
  win.on('unresponsive', () => { allowClose = true; });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  if (process.env.MUSIC_DEVTOOLS) win.webContents.openDevTools({ mode: 'detach' });
  await win.loadFile(path.join(__dirname, 'renderer', 'index.html'), startedWithFrame ? { query: { frame: 'system' } } : undefined);
}

// one Music at a time: opening it again brings the running window forward
const firstCopy = app.requestSingleInstanceLock();
if (!firstCopy) app.exit(0);
app.on('second-instance', () => { if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });

app.whenReady().then(async () => {
  if (!firstCopy) return;
  config = goodConfig(await readJson(userFile('config.json'), {}));
  if (process.env.MUSIC_ROOT) config.root = process.env.MUSIC_ROOT;
  if (config.root && !fs.existsSync(config.root)) index = { root: null, tracks: {}, coverDirs: [] };
  else index = goodIndex(await readJson(userFile('index-cache.json'), null));
  if (index.root !== config.root) index = { root: config.root, tracks: {}, coverDirs: [] };
  indexComplete = Object.keys(index.tracks).length > 0;
  // lets the output picker list speakers and headphones by name; nothing is recorded
  const audioOnly = (perm) => perm === 'media' || perm === 'speaker-selection';
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => audioOnly(perm));
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(audioOnly(perm)));
  registerProtocol();
  registerIpc();
  await createWindow();
  if (config.root && fs.existsSync(config.root)) scan().then(async () => win && !win.isDestroyed() && win.webContents.send('lib:updated', await snapshot()));
});
/* watch for a player being plugged in or removed */
let knownDevices = null, watching = false;
async function watchDevices() {
  if (watching) return; watching = true;
  try { await lookForDevices(); } finally { watching = false; }
}
async function lookForDevices() {
  let list = [];
  try { list = await device.candidates(); } catch { return; }
  const send = (ch, p) => win && !win.isDestroyed() && win.webContents.send(ch, p);
  if (knownDevices) {
    for (const m of list) {
      if (knownDevices.includes(m)) continue;
      if (config.root) { try { const c = await device.getConfig(); if (c.mount !== m) { c.mount = m; await device.save(c); } } catch {} }
      send('dev:connected', await device.info(m));
    }
    for (const m of knownDevices) if (!list.includes(m)) send('dev:disconnected', { mount: m });
  }
  knownDevices = list;
}
app.whenReady().then(() => { if (!firstCopy) return; updater.start(); watchDevices(); setInterval(watchDevices, 2500); cd.start(); });
app.on('window-all-closed', () => app.quit());
