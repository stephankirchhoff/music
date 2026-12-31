'use strict';
/* Runs in a worker thread. Reading and writing tags is blocking work, and saving into a large file on a
   network drive can take a while. Doing it here keeps the window responsive. */
const { parentPort } = require('worker_threads');
const path = require('path');
const { File, ReadStyle, Picture, Id3v2Settings } = require('node-taglib-sharp');

const splitList = (s) => String(s || '').split(/\s*[,;]\s*/).filter(Boolean);
/* ";" always separates artists. A comma only does when the file already lists several, so "Tyler, The Creator" stays one. */
const artists = (s, now) => { s = String(s || '').trim(); now = now || []; return s === now.join(', ') ? now : s.split(now.length > 1 ? /\s*[,;]\s*/ : /\s*;\s*/).filter(Boolean); };
function open(abs, style, fn) {
  let f = null;
  try { f = style == null ? File.createFromPath(abs) : File.createFromPath(abs, undefined, style); return fn(f); }
  finally { if (f) try { f.dispose(); } catch {} }
}

const ops = {
  read(abs, rel, mtime, size) {
    const base = path.basename(rel, path.extname(rel));
    const t = { path: rel, mtime, size, format: path.extname(rel).slice(1).toLowerCase(), title: base, artist: '', albumArtist: '', album: '', track: 0, disc: 0, year: 0, genre: '', duration: 0, bitrate: 0, hasArt: false, error: null };
    try {
      open(abs, ReadStyle.Average | ReadStyle.PictureLazy, (f) => {
        const g = f.tag;
        t.title = g.title || base; t.artist = (g.performers || []).join(', '); t.albumArtist = (g.albumArtists || []).join(', ');
        t.album = g.album || ''; t.track = g.track || 0; t.disc = g.disc || 0; t.year = g.year || 0; t.genre = (g.genres || []).join(', ');
        t.hasArt = (g.pictures || []).length > 0;
        t.duration = Math.round((f.properties.durationMilliseconds || 0) / 1000); t.bitrate = Math.round(f.properties.audioBitrate || 0);
      });
    } catch (e) { t.error = String(e.message || e); }
    return t;
  },
  write(abs, fields, cover) {
    const slow = +process.env.MUSIC_WRITE_DELAY || 0;   // development aid: pretend the drive is slow
    if (slow) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, slow);
    open(abs, null, (f) => {
      const g = f.tag;
      if ('title' in fields) g.title = fields.title || undefined;
      if ('artist' in fields) g.performers = artists(fields.artist, g.performers);
      if ('albumArtist' in fields) g.albumArtists = artists(fields.albumArtist, g.albumArtists);
      if ('album' in fields) g.album = fields.album || undefined;
      if ('track' in fields) g.track = parseInt(fields.track, 10) || 0;
      if ('disc' in fields) g.disc = parseInt(fields.disc, 10) || 0;
      if ('year' in fields) g.year = parseInt(fields.year, 10) || 0;
      if ('genre' in fields) g.genres = splitList(fields.genre);
      if (cover === 'remove') g.pictures = [];
      else if (cover) g.pictures = [Picture.fromPath(cover)];
      f.save();
    });
    return true;
  },
  pic(abs) {
    return open(abs, ReadStyle.PictureLazy, (f) => { const pics = f.tag.pictures || []; return pics.length ? pics[0].data.toByteArray() : null; });
  },
  replacePic(abs, imagePath) {
    open(abs, null, (f) => { const pics = f.tag.pictures || []; f.tag.pictures = [Picture.fromPath(imagePath), ...pics.slice(1)]; f.save(); });
    return true;
  },
  devprep(tmp, strip, title) {   // device copy: ID3v2.3, optional cover removal
    const prev = [Id3v2Settings.forceDefaultVersion, Id3v2Settings.defaultVersion];
    try {
      Id3v2Settings.forceDefaultVersion = true; Id3v2Settings.defaultVersion = 3;
      open(tmp, null, (f) => { if (strip) f.tag.pictures = []; if (!f.tag.title) f.tag.title = title; f.save(); });
    } finally { Id3v2Settings.forceDefaultVersion = prev[0]; Id3v2Settings.defaultVersion = prev[1]; }
    return true;
  }
};

parentPort.on('message', ({ id, op, args }) => {
  try { parentPort.postMessage({ id, result: ops[op](...args) }); }
  catch (e) { parentPort.postMessage({ id, error: String((e && e.message) || e) }); }
});
