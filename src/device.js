'use strict';
/* Sync to a simple USB music player, made for the least capable ones:
   - many show the FILE NAME while playing, so device files are named "NN Title".
   - Artists / Albums / Genres menus are built from tags.
   - playlists: .m3u with backslashes, CRLF line ends and paths relative to the playlist file.
   Only files listed in the device's .music-sync.json are ever changed or removed. */
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');

const MANIFEST = '.music-sync.json';
const MUSIC_DIR = 'Audio/Album';
const PODCAST_DIR = 'Audio/Podcasts';
const BOOK_DIR = 'Audio/Audiobooks';
const MAC_JUNK = ['.Spotlight-V100', '.fseventsd', '.Trashes', '.TemporaryItems', '.DS_Store'];
const DEFAULTS = {
  mount: null,
  select: { allMusic: false, albums: [], playlists: [], shows: [], books: [] },
  options: { stripArt: true, unplayedOnly: true, playlistEncoding: 'latin1' }
};

const albumKey = (t) => (t.kind === 'audiobook' ? (t.author || 'Unknown author') + '\u0000' + (t.book || 'Unknown book') : (t.albumArtist || t.artist || 'Unknown artist') + '\u0000' + (t.album || 'Unknown album'));
const showName = (t) => t.album || t.artist || t.path.split('/').slice(-2, -1)[0] || 'Unknown show';
const PUNCT = { '‘': "'", '’': "'", '“': "'", '”': "'", '–': '-', '—': '-', '…': '...' };

function clean(s, enc) {
  s = String(s || '').normalize('NFC').replace(/[‘’“”–—…]/g, (c) => PUNCT[c])
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (enc === 'latin1') {
    s = [...s].map((ch) => (ch.codePointAt(0) < 256 ? ch : (ch.normalize('NFKD').replace(/[^\x20-\x7e]/g, '') || '_'))).join('');
  }
  s = s.slice(0, 90).replace(/[. ]+$/, '').trim();
  return s || 'Unknown';
}

module.exports = function createDevice(ctx) {
  let busy = false, cancel = false;
  const cfgFile = () => path.join(ctx.root(), ctx.stateDir, 'device.json');

  async function getConfig() {
    const saved = ctx.root() ? await ctx.readLib(cfgFile(), {}) : {};
    const select = Object.assign({}, DEFAULTS.select, saved.select);
    for (const k of ['albums', 'playlists', 'shows', 'books']) if (!Array.isArray(select[k])) select[k] = [];
    return { mount: typeof saved.mount === 'string' ? saved.mount : null, name: typeof saved.name === 'string' ? saved.name : null, select, options: Object.assign({}, DEFAULTS.options, saved.options) };
  }
  async function saveConfig(cfg) {
    await ctx.writeLib(cfgFile(), cfg);
  }

  /* Renamed in the library: what was chosen for the player stays chosen under its new name.
     moves: [select list, old key, new key, is the old one gone] */
  async function renamed(moves) {
    if (!moves.length || !ctx.root()) return;
    const cfg = await getConfig(); let hit = false;
    for (const [list, from, to, gone] of moves) {
      const s = new Set(cfg.select[list]); if (from === to || !s.has(from)) continue;
      if (to) s.add(to); if (gone) s.delete(from); cfg.select[list] = [...s]; hit = true;
    }
    if (hit) await saveConfig(cfg);
  }
  const keyOf = (t) => (t.kind === 'podcast' ? ['shows', showName(t)] : t.kind === 'audiobook' ? ['books', albumKey(t)] : ['albums', albumKey(t)]);

  async function candidates() {
    const user = os.userInfo().username;
    const out = [];
    const extra = (process.env.MUSIC_MEDIA_DIRS || '').split(':').filter(Boolean);
    for (const base of [`/run/media/${user}`, `/media/${user}`, '/media', '/mnt', ...extra]) {
      let names = [];
      try { names = await fsp.readdir(base); } catch { continue; }
      for (const n of names) {
        const p = path.join(base, n);
        const known = fs.existsSync(path.join(p, MANIFEST)) || fs.existsSync(path.join(p, 'MUSIC.LIB'));
        if (known && !out.includes(p)) out.push(p);
      }
    }
    return out;
  }

  async function readManifest(mount) {
    let m = null;
    try { m = JSON.parse(await fsp.readFile(path.join(mount, MANIFEST), 'utf8')); } catch {}
    // the list comes from a removable drive: only accept entries that stay on that drive
    const inside = (d) => typeof d === 'string' && d !== '' && !d.split(/[\\/]/).includes('..') && !path.isAbsolute(d);
    const files = {};
    if (m && m.files && typeof m.files === 'object') for (const [d, f] of Object.entries(m.files)) if (inside(d) && f && typeof f === 'object') files[d] = f;
    return { files, playlists: m && Array.isArray(m.playlists) ? m.playlists.filter((d) => inside(d) && /\.m3u$/i.test(d)) : [], lastSync: (m && +m.lastSync) || 0 };
  }
  async function writeManifest(mount, m) {   // written aside first, so pulling the plug never leaves half a list
    const tmp = path.join(mount, MANIFEST + '.tmp');
    await fsp.writeFile(tmp, JSON.stringify(m)); await fsp.rename(tmp, path.join(mount, MANIFEST));
  }

  /* Work out which library files belong on the device and what they are called there. */
  async function targets(cfg) {
    const tracks = ctx.tracks();
    const enc = cfg.options.playlistEncoding;
    const positions = (await ctx.state()).positions || {};
    const chosen = new Map();
    const albums = new Set(cfg.select.albums), shows = new Set(cfg.select.shows), books = new Set(cfg.select.books || []);
    for (const t of Object.values(tracks)) {
      if (t.error) continue;
      if (t.kind === 'music' && (cfg.select.allMusic || albums.has(albumKey(t)))) chosen.set(t.path, t);
      if (t.kind === 'audiobook' && books.has(albumKey(t))) chosen.set(t.path, t);
      if (t.kind === 'podcast' && shows.has(showName(t))) {
        if (cfg.options.unplayedOnly && positions[t.path] && positions[t.path].done) continue;
        chosen.set(t.path, t);
      }
    }
    const lists = (await ctx.playlists()).filter((p) => cfg.select.playlists.includes(p.file));
    for (const p of lists) for (const rel of p.items) if (tracks[rel] && !tracks[rel].error) chosen.set(rel, tracks[rel]);

    const files = new Map(), bySrc = new Map();
    const ordered = [...chosen.values()].sort((a, b) => a.path.localeCompare(b.path));
    for (const t of ordered) {
      let dir, name;
      if (t.kind === 'podcast') { dir = `${PODCAST_DIR}/${clean(showName(t), enc)}`; name = clean(t.title, enc); }
      else {
        const base = t.kind === 'audiobook' ? BOOK_DIR : MUSIC_DIR;
        dir = t.kind === 'audiobook' ? `${base}/${clean(t.author || 'Unknown author', enc)}/${clean(t.book || 'Unknown book', enc)}` : `${base}/${clean(t.albumArtist || t.artist || 'Unknown artist', enc)}/${clean(t.album || 'Unknown album', enc)}`;
        const no = t.track ? `${t.disc > 1 ? t.disc + '-' : ''}${String(t.track).padStart(2, '0')} ` : '';
        name = clean(no + t.title, enc);
      }
      let dev = `${dir}/${name}.${t.format}`, n = 2;
      while (files.has(dev.toLowerCase())) dev = `${dir}/${name} (${n++}).${t.format}`;
      files.set(dev.toLowerCase(), { dev, t });
      bySrc.set(t.path, dev);
    }
    const playlists = lists.map((p) => ({ dev: clean(p.name, enc) + '.m3u', lines: p.items.map((rel) => bySrc.get(rel)).filter(Boolean).map((d) => d.split('/').join('\\')) }));
    return { files: [...files.values()], playlists };
  }

  async function plan(cfg) {
    cfg = cfg || await getConfig();
    if (!cfg.mount) return { error: 'No device folder selected' };
    if (!fs.existsSync(cfg.mount)) return { error: 'Device is not connected' };
    if (!await ctx.settled()) return { error: 'The library folder cannot be reached' };   // never plan from a library that is only half read
    const man = await readManifest(cfg.mount);
    const tg = await targets(cfg);
    const copy = [], keep = new Set();
    let copyBytes = 0, totalBytes = 0;
    for (const { dev, t } of tg.files) {
      keep.add(dev);
      totalBytes += t.size;
      const m = man.files[dev];
      const same = m && m.src === t.path && m.mtime === t.mtime && m.size === t.size && m.strip === !!cfg.options.stripArt && fs.existsSync(path.join(cfg.mount, dev));
      if (!same) { copy.push({ dev, t, src: ctx.toAbs(t.path) }); copyBytes += t.size; }
    }
    const remove = Object.keys(man.files).filter((d) => !keep.has(d));
    const oldLists = (man.playlists || []).filter((d) => !tg.playlists.some((p) => p.dev === d));
    let free = 0, size = 0;
    try { const s = await fsp.statfs(cfg.mount); free = s.bavail * s.bsize; size = s.blocks * s.bsize; } catch {}
    const syncedBytes = Object.values(man.files).reduce((n, f) => n + (f.size || 0), 0);
    const seconds = tg.files.reduce((n, f) => n + (f.t.duration || 0), 0);
    return { copy, remove, oldLists, playlists: tg.playlists, copyBytes, totalBytes, count: tg.files.length, free, size, man, syncedBytes, seconds, onDevice: Object.keys(man.files).length, lastSync: man.lastSync || 0 };
  }

  /* Copy with live progress. Each half-megabyte block is written straight through to the player
     (no operating-system cache in between), so the bar moves as the data really lands on the device. */
  const SLOW = +process.env.MUSIC_SYNC_DELAY || 0;   // development aid only
  const BLOCK = 512 * 1024;
  async function streamCopy(src, dest, onFrac) {
    const total = (await fsp.stat(src)).size || 1;
    const C = fs.constants;
    const inp = await fsp.open(src, 'r');
    let out = null, direct = true;
    try {
      try { out = await fsp.open(dest, C.O_WRONLY | C.O_CREAT | C.O_TRUNC | C.O_DSYNC, 0o644); }
      catch { direct = false; out = await fsp.open(dest, 'w'); }           // file system without that mode: flush by hand below
      const buf = Buffer.allocUnsafe(BLOCK);
      let done = 0, blocks = 0;
      for (;;) {
        const { bytesRead } = await inp.read(buf, 0, BLOCK, null);
        if (!bytesRead) break;
        for (let off = 0; off < bytesRead;) off += (await out.write(buf, off, bytesRead - off)).bytesWritten;
        if (!direct && ++blocks % 4 === 0) await out.datasync().catch(() => {});
        done += bytesRead; onFrac(done / total);
        if (cancel) throw new Error('cancelled');
        if (SLOW) await new Promise((r) => setTimeout(r, SLOW));
      }
      await out.sync().catch(() => {});
    } finally { await inp.close().catch(() => {}); if (out) await out.close().catch(() => {}); }
  }

  /* Device copy: ID3v2.3 for MP3, covers removed if asked. The library file is never touched. */
  async function copyProcessed(srcAbs, destAbs, t, opts, onFrac) {
    await fsp.mkdir(path.dirname(destAbs), { recursive: true });
    const strip = opts.stripArt && t.hasArt;
    if (t.format !== 'mp3' && !strip) return streamCopy(srcAbs, destAbs, onFrac);
    const tmp = path.join(os.tmpdir(), `music-sync-${process.pid}.${t.format}`);
    await fsp.copyFile(srcAbs, tmp);
    await fsp.chmod(tmp, 0o644).catch(() => {});
    try { await ctx.tag('devprep', tmp, strip, t.title); } catch (e) { await fsp.rm(tmp, { force: true }); throw e; }
    try { await streamCopy(tmp, destAbs, onFrac); } finally { await fsp.rm(tmp, { force: true }); }
  }

  async function pruneEmpty(mount, devRel) {
    let dir = path.dirname(path.join(mount, devRel));
    const stop = [path.join(mount, MUSIC_DIR), path.join(mount, PODCAST_DIR), path.join(mount, BOOK_DIR), mount].map((p) => path.resolve(p));
    while (!stop.includes(path.resolve(dir))) {
      try { await fsp.rmdir(dir); } catch { break; }
      dir = path.dirname(dir);
    }
  }

  async function sync() {
    if (busy) throw new Error('A sync is already running');
    busy = true; cancel = false;
    const send = (p) => ctx.send('dev:progress', p);
    const result = { copied: 0, removed: 0, playlists: 0, failed: [], cancelled: false };
    try {
      const cfg = await getConfig();
      const p = await plan(cfg);
      if (p.error) throw new Error(p.error);
      const freed = p.remove.reduce((n, d) => n + ((p.man.files[d] || {}).size || 0), 0);
      if (p.copyBytes > p.free + freed) throw new Error('Not enough free space on the device');
      const man = p.man; man.files = man.files || {};
      const total = p.remove.length + p.copy.length;
      const started = Date.now();
      let done = 0, bytesDone = 0, lastSend = 0;
      const base = { total, files: p.copy.length, bytesTotal: p.copyBytes };
      send({ ...base, phase: 'start', done: 0, bytesDone: 0 });
      for (const d of p.remove) {
        if (cancel) break;
        send({ ...base, phase: 'remove', done: done++, bytesDone, text: 'Removing ' + path.basename(d), name: path.basename(d) });
        await fsp.rm(path.join(cfg.mount, d), { force: true });
        delete man.files[d]; await pruneEmpty(cfg.mount, d); result.removed++;
      }
      let fileNo = 0;
      for (const { dev, t, src } of p.copy) {
        if (cancel) break;
        fileNo++;
        const info = { ...base, phase: 'copy', done, fileNo, src: t.path, name: path.basename(dev), fileBytes: t.size, text: 'Copying ' + path.basename(dev) };
        send({ ...info, bytesDone, frac: 0, prep: true });
        const dest = path.join(cfg.mount, dev);
        try {
          await copyProcessed(src, dest, t, cfg.options, (frac) => {
            if (frac < 1 && Date.now() - lastSend < 120) return; lastSend = Date.now();
            send({ ...info, bytesDone: bytesDone + frac * t.size, frac });
          });
          man.files[dev] = { src: t.path, mtime: t.mtime, size: t.size, strip: !!cfg.options.stripArt };
          result.copied++; result.bytes = (result.bytes || 0) + t.size;
          send({ ...info, phase: 'copied', done: done + 1, bytesDone: bytesDone + t.size, frac: 1 });
        } catch (e) {
          await fsp.rm(dest, { force: true }).catch(() => {});
          if (e.message !== 'cancelled') result.failed.push(`${path.basename(dev)}: ${e.message}`);
        }
        bytesDone += t.size; done++;
        if (result.copied % 20 === 0) await writeManifest(cfg.mount, man);
      }
      result.ms = 0;
      if (!cancel) {
        for (const d of p.oldLists) await fsp.rm(path.join(cfg.mount, d), { force: true });
        for (const pl of p.playlists) {
          const text = pl.lines.join('\r\n') + '\r\n';
          const enc = cfg.options.playlistEncoding;
          const buf = enc === 'utf16le' ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])
            : enc === 'utf8bom' ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')])
            : Buffer.from(text, enc === 'utf8' ? 'utf8' : 'latin1');
          await fsp.writeFile(path.join(cfg.mount, pl.dev), buf);
          result.playlists++;
        }
        man.playlists = p.playlists.map((x) => x.dev);
      }
      if (!cancel) man.lastSync = Date.now();
      await writeManifest(cfg.mount, man);
      result.cancelled = cancel; result.ms = Date.now() - started; result.bytes = result.bytes || 0;
      return result;
    } finally { busy = false; }
  }

  async function macJunk(mount) {
    const found = [];
    async function walk(dir, depth) {
      let entries = [];
      try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const abs = path.join(dir, e.name);
        if (MAC_JUNK.includes(e.name) || (e.isFile() && e.name.startsWith('._'))) found.push(abs);
        else if (e.isDirectory() && depth < 6) await walk(abs, depth + 1);
      }
    }
    await walk(mount, 0);
    return found;
  }

  const guessName = (mount) => path.basename(mount);
  async function info(mount) {
    let cfg = { name: null }; try { if (ctx.root()) cfg = await getConfig(); } catch {}
    let free = 0, size = 0;
    try { const st = await fsp.statfs(mount); free = st.bavail * st.bsize; size = st.blocks * st.bsize; } catch {}
    return { mount, label: path.basename(mount), name: cfg.name || guessName(mount), free, size };
  }

  return {
    candidates, info, getConfig, renamed, keyOf,
    get: async () => { const config = await getConfig(); const list = await candidates(); return { config, candidates: list, connected: !!config.mount && fs.existsSync(config.mount), label: config.mount ? path.basename(config.mount) : '', name: config.name || (config.mount ? guessName(config.mount) : 'No device') }; },
    save: saveConfig,
    plan: async () => { const p = await plan(); return p.error ? p : { copy: p.copy.length, remove: p.remove.length, playlists: p.playlists.length, copyBytes: p.copyBytes, totalBytes: p.totalBytes, count: p.count, free: p.free, size: p.size, syncedBytes: p.syncedBytes, seconds: p.seconds, onDevice: p.onDevice, lastSync: p.lastSync }; },
    sync, cancel: () => { cancel = true; },
    macJunk: async () => { const c = await getConfig(); return c.mount ? (await macJunk(c.mount)).map((a) => path.relative(c.mount, a)) : []; },
    cleanMac: async () => { const c = await getConfig(); if (!c.mount) return 0; const list = await macJunk(c.mount); for (const a of list) await fsp.rm(a, { recursive: true, force: true }); return list.length; }
  };
};
