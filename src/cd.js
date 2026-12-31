'use strict';
/* Audio CD ripping.
   Reads with cdparanoia (error-correcting, the standard careful CD reader on Linux), optionally twice to
   compare both reads, encodes to FLAC with the flac tool (which re-checks its own output), then tags the
   files and adds them to the library. Album and track names come from MusicBrainz via the disc's fingerprint.
   Needs two small system tools: cdparanoia and flac. */
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const SECTOR = 2352;                       // bytes of audio in one CD sector (1/75 second)
const UA = 'Music/1.0 ( https://github.com/stephankirchhoff/music )';
const run = (cmd, args, opts = {}) => new Promise((resolve) => {
  execFile(cmd, args, { timeout: 30000, maxBuffer: 4 << 20, ...opts }, (err, stdout, stderr) => resolve({ ok: !err, code: err ? err.code : 0, stdout: String(stdout || ''), stderr: String(stderr || '') }));
});
const clean = (s) => String(s || '').normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 120) || 'Unknown';

function discId(first, last, leadout, offsets) {
  let s = first.toString(16).toUpperCase().padStart(2, '0') + last.toString(16).toUpperCase().padStart(2, '0');
  const a = new Array(100).fill(0); a[0] = leadout; offsets.forEach((o, i) => (a[i + 1] = o));
  for (const v of a) s += v.toString(16).toUpperCase().padStart(8, '0');
  return crypto.createHash('sha1').update(s, 'ascii').digest('base64').replace(/\+/g, '.').replace(/\//g, '_').replace(/=/g, '-');
}
/* "  1.    16503 [03:40.03]        0 [00:00.00]    no   no  2" */
function parseToc(text) {
  const tracks = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\.\s+(\d+)\s+\[[\d:.]+\]\s+(\d+)\s+\[/.exec(line);
    if (m) tracks.push({ n: +m[1], sectors: +m[2], begin: +m[3], seconds: Math.round(+m[2] / 75) });
  }
  if (!tracks.length) return null;
  const last = tracks[tracks.length - 1];
  const offsets = tracks.map((t) => t.begin + 150), leadout = last.begin + last.sectors + 150;
  return { tracks, first: tracks[0].n, last: last.n, offsets, leadout, discId: discId(tracks[0].n, last.n, leadout, offsets), toc: [tracks[0].n, last.n, leadout, ...offsets].join('+') };
}
const sha1File = (file) => new Promise((resolve, reject) => { const h = crypto.createHash('sha1'); fs.createReadStream(file, { start: 44 }).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject); });

module.exports = function createCd(ctx) {
  let state = { present: false }, job = null, child = null, cancelled = false, timer = null, checking = false;

  async function tools() {
    const has = async (name) => (await run('sh', ['-c', `command -v ${name}`])).ok;
    return { cdparanoia: await has('cdparanoia'), flac: await has('flac') };
  }
  async function drives() {
    if (process.env.MUSIC_CD_DEVICE) return [process.env.MUSIC_CD_DEVICE];   // development aid
    try { return (await fsp.readdir('/dev')).filter((n) => /^sr\d+$/.test(n)).map((n) => '/dev/' + n); } catch { return []; }
  }
  /* Is there an audio disc in a drive? udev knows without spinning the disc up. */
  async function probe(dev) {
    const u = await run('udevadm', ['info', '--query=property', '--name=' + dev]);
    if (u.ok) {
      const get = (k) => (new RegExp('^' + k + '=(.*)$', 'm').exec(u.stdout) || [])[1];
      return { known: true, audio: +(get('ID_CDROM_MEDIA_TRACK_COUNT_AUDIO') || 0) > 0, model: (get('ID_MODEL') || '').replace(/_/g, ' ').trim() };
    }
    return { known: false, audio: false, model: '' };
  }
  async function check(force) {
    if (checking || job) return; checking = true;
    try {
      let found = null;
      for (const dev of await drives()) { const p = await probe(dev); if (p.audio || (!p.known && force)) { found = { dev, model: p.model }; break; } }
      if (!found) { if (state.present) { state = { present: false }; ctx.send('cd:changed', state); } return; }
      if (state.present && state.device === found.dev && !force) return;
      const q = await run('cdparanoia', ['-Q', '-d', found.dev], { timeout: 60000 });
      const toc = parseToc(q.stderr + '\n' + q.stdout);
      if (!toc) { if (state.present) { state = { present: false }; ctx.send('cd:changed', state); } return; }
      state = { present: true, device: found.dev, model: found.model || 'CD drive', ...toc };
      ctx.send('cd:changed', state);
    } finally { checking = false; }
  }

  /* Names from MusicBrainz, by exact disc fingerprint first, by track layout as a fallback. */
  async function lookup() {
    if (!state.present) return { candidates: [] };
    const url = `https://musicbrainz.org/ws/2/discid/${encodeURIComponent(state.discId)}?toc=${state.toc}&inc=artists+recordings&fmt=json`;
    let data;
    if (process.env.MUSIC_MB_FIXTURE) data = JSON.parse(await fsp.readFile(process.env.MUSIC_MB_FIXTURE, 'utf8'));   // development aid
    else try { const res = await ctx.fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) }); if (!res.ok && res.status !== 404) throw new Error('MusicBrainz answered ' + res.status); data = res.ok ? await res.json() : {}; }
    catch (e) { return { candidates: [], error: String(e.message || e) }; }
    const n = state.tracks.length, out = [];
    for (const r of data.releases || []) {
      const media = r.media || [];
      const m = media.find((x) => (x.discs || []).some((d) => d.id === state.discId)) || media.find((x) => (x.tracks || []).length === n) || media[0];
      if (!m || !(m.tracks || []).length) continue;
      const credit = (a) => (a || []).map((c) => (c.name || (c.artist && c.artist.name) || '') + (c.joinphrase || '')).join('');
      const artist = credit(r['artist-credit']);
      out.push({ mbid: r.id, album: r.title + (media.length > 1 ? ` (Disc ${m.position})` : ''), artist, year: (r.date || '').slice(0, 4), country: r.country || '', exact: (m.discs || []).some((d) => d.id === state.discId),
        tracks: m.tracks.map((t) => ({ title: t.title || (t.recording && t.recording.title) || '', artist: credit(t['artist-credit']) || artist })) });
    }
    out.sort((a, b) => (b.exact - a.exact) || (Math.abs(a.tracks.length - n) - Math.abs(b.tracks.length - n)));
    return { candidates: out.slice(0, 12) };
  }
  async function cover(mbid) {
    try { const res = await ctx.fetch(`https://coverartarchive.org/release/${encodeURIComponent(mbid)}/front-500`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(20000) }); if (!res.ok) return null; return new Uint8Array(await res.arrayBuffer()); }
    catch { return null; }
  }

  function spawnWait(cmd, args, onTick) {
    return new Promise((resolve) => {
      let err = '';
      child = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
      child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
      const tick = onTick ? setInterval(onTick, 300) : null;
      child.on('error', (e) => { clearInterval(tick); child = null; resolve({ ok: false, err: String(e.message) }); });
      child.on('close', (code) => { clearInterval(tick); child = null; resolve({ ok: code === 0, err }); });
    });
  }

  async function rip(req) {
    if (job) throw new Error('A rip is already running');
    if (!state.present) throw new Error('No audio CD in the drive');
    const t0 = await tools(); if (!t0.cdparanoia || !t0.flac) throw new Error('cdparanoia and flac need to be installed first');
    const root = ctx.root(); if (!root) throw new Error('Choose your library folder first');
    cancelled = false; job = { running: true };
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'music-rip-'));
    const base = req.audiobook ? ctx.audiobookFolder() : (fs.existsSync(path.join(root, 'Music')) ? 'Music' : '');
    const relDir = path.posix.join(base, clean(req.artist), clean(req.album));
    const absDir = path.join(root, relDir);
    const want = req.tracks.filter((t) => state.tracks.some((s) => s.n === t.n));
    const passes = req.verify ? 2 : 1;
    const totalWork = want.reduce((n, t) => n + state.tracks.find((s) => s.n === t.n).sectors, 0) * passes || 1;
    let workDone = 0;
    const result = { dir: relDir, ripped: [], failed: [], unverified: [], cancelled: false, seconds: 0 };
    const started = Date.now(), log = [`Music rip log`, `Date: ${new Date().toISOString()}`, `Drive: ${state.model} (${state.device})`, `Disc ID: ${state.discId}`, `Album: ${req.artist} / ${req.album}`, `Read: cdparanoia, full error correction${req.strict ? ', stops on unreadable spots' : ''}${req.verify ? ', every track read twice and compared' : ''}`, ''];
    const send = (p) => ctx.send('cd:progress', { ...p, overall: Math.min(1, workDone / totalWork), count: want.length });
    let coverPath = null;
    try {
      await fsp.mkdir(absDir, { recursive: true });
      if (req.cover && req.cover.length) { coverPath = path.join(tmp, 'cover.jpg'); await fsp.writeFile(coverPath, Buffer.from(req.cover)); }
      for (let i = 0; i < want.length && !cancelled; i++) {
        const t = want[i], info = state.tracks.find((s) => s.n === t.n), nn = String(t.n).padStart(2, '0');
        const title = (t.title || '').trim() || `Track ${nn}`;
        const rel = path.posix.join(relDir, `${nn} ${clean(title)}.flac`), dest = path.join(root, rel);
        if (fs.existsSync(dest)) { result.failed.push({ n: t.n, title, why: 'A file with this name is already in the library' }); workDone += info.sectors * passes; continue; }
        const expect = info.sectors * SECTOR + 44;
        const read = async (file, phase) => {
          const before = workDone;
          const args = ['-d', state.device, ...(req.strict ? ['-X'] : []), '-q', String(t.n), file];
          const r = await spawnWait('cdparanoia', args, () => { let sz = 0; try { sz = fs.statSync(file).size; } catch {} const f = Math.min(1, sz / expect); workDone = before + f * info.sectors; send({ i, n: t.n, title, phase, frac: f }); });
          workDone = before + info.sectors;
          return r.ok && fs.existsSync(file) && fs.statSync(file).size > 44 ? null : (r.err.trim().split('\n').pop() || 'The drive could not read this track');
        };
        const a = path.join(tmp, `t${nn}-a.wav`), b = path.join(tmp, `t${nn}-b.wav`);
        let why = await read(a, 'read'), verified = false, sum = '', reads = 1;
        if (!why && !cancelled) {
          sum = await sha1File(a);
          if (req.verify) {
            why = await read(b, 'verify');
            if (!why && !cancelled) {
              const s2 = await sha1File(b); reads = 2;
              if (s2 === sum) verified = true;
              else {                                    // the two reads differ: read a third time and accept two that agree
                const c = path.join(tmp, `t${nn}-c.wav`); const w3 = await read(c, 'verify');
                reads = 3; if (!w3) { const s3 = await sha1File(c); if (s3 === sum) verified = true; else if (s3 === s2) { await fsp.copyFile(b, a); sum = s2; verified = true; } }
                await fsp.rm(c, { force: true });
              }
            }
            await fsp.rm(b, { force: true });
          }
        }
        if (cancelled) break;
        if (why) { result.failed.push({ n: t.n, title, why }); log.push(`Track ${nn}  FAILED  ${why}`); await fsp.rm(a, { force: true }); continue; }
        send({ i, n: t.n, title, phase: 'encode', frac: 1 });
        const flacTmp = path.join(tmp, `t${nn}.flac`);
        const enc = await spawnWait('flac', ['--best', '--verify', '--silent', '-f', '-o', flacTmp, a]);
        await fsp.rm(a, { force: true });
        if (!enc.ok) { result.failed.push({ n: t.n, title, why: 'Encoding to FLAC failed' }); log.push(`Track ${nn}  FAILED  flac: ${enc.err.trim().split('\n').pop()}`); continue; }
        try { await fsp.copyFile(flacTmp, dest); }
        catch (e) { await fsp.rm(dest, { force: true }).catch(() => {}); await fsp.rm(flacTmp, { force: true }); result.failed.push({ n: t.n, title, why: 'Could not be saved to the library: ' + e.message }); log.push(`Track ${nn}  FAILED  ${e.message}`); continue; }
        await fsp.rm(flacTmp, { force: true });
        try { await ctx.tagWrite('write', dest, { title, artist: t.artist || req.artist, albumArtist: req.artist, album: req.album, track: t.n, year: req.year || '', genre: req.audiobook ? 'Audiobook' : (req.genre || '') }, coverPath); } catch (e) { log.push(`Track ${nn}  tags could not be written: ${e.message}`); }
        await ctx.addToIndex(rel).catch(() => {});       // the next rescan finds it
        result.ripped.push({ n: t.n, title, path: rel });
        if (req.verify && !verified) result.unverified.push({ n: t.n, title });
        log.push(`Track ${nn}  ${req.verify ? (verified ? (reads === 3 ? 'verified (first two reads differed, third read settled it)' : 'verified (two identical reads)') : 'NOT VERIFIED (reads differed)') : 'read once'}  audio sha1 ${sum}  ${title}`);
        send({ i, n: t.n, title, phase: 'done', frac: 1, verified });
      }
      result.cancelled = cancelled; result.seconds = Math.round((Date.now() - started) / 1000);
      if (result.ripped.length) { log.push('', `Finished in ${result.seconds} s. ${result.ripped.length} ripped, ${result.failed.length} failed, ${result.unverified.length} not verified.`); await fsp.writeFile(path.join(absDir, 'rip-log.txt'), log.join('\n') + '\n').catch(() => {}); await ctx.saveIndex(); }
      else await fsp.rmdir(absDir).catch(() => {});
      if (req.eject && !cancelled && !result.failed.length) { await run('eject', [state.device]); }
      return result;
    } finally {
      job = null; await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
      setTimeout(() => check(false), 1500);
    }
  }

  return {
    start() { check(false); timer = setInterval(() => check(false), 4000); },
    stop() { clearInterval(timer); },
    get: async () => ({ ...state, tools: await tools(), busy: !!job }),
    recheck: async () => { await check(true); return { ...state, tools: await tools(), busy: !!job }; },
    lookup, cover, rip,
    cancel() { cancelled = true; if (child) try { child.kill('SIGTERM'); } catch {} },
    eject: async () => { if (state.present && !job) await run('eject', [state.device]); },
    _parseToc: parseToc
  };
};
