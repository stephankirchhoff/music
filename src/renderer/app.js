'use strict';
const api = window.bridge;
const $ = (id) => document.getElementById(id);
const ROW = 38;

let lib = { root: null, tracks: [], playlists: [], state: { positions: {} } };
let byPath = new Map();
let view = { name: 'albums', arg: null };
let backStack = [];
let query = '';
let rows = [];             // tracks shown in the current list (may contain {missing:true})
let selection = new Set(); // indexes into rows
let anchor = -1;
let queue = [], qi = -1, shuffle = false, repeat = false;
let renderRows = null;

/* ---------- helpers ---------- */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid);
  return el;
}
const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const cmp = (a, b) => coll.compare(a || '', b || '');
const fmt = (s) => { s = Math.max(0, Math.round(s || 0)); const hh = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = String(s % 60).padStart(2, '0'); return hh ? `${hh}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`; };
const mediaUrl = (p) => 'music://media/' + encodeURIComponent(p);
const artUrl = (t, size) => `music://art/${encodeURIComponent(t.path)}?s=${size}&v=${Math.round(t.mtime)}`;
// audiobooks use the book and author worked out by the library (tags first, then folder or file name)
const albumArtist = (t) => (t.kind === 'audiobook' ? t.author || 'Unknown author' : t.albumArtist || t.artist || 'Unknown artist');
const albumName = (t) => (t.kind === 'audiobook' ? t.book || 'Unknown book' : t.album || 'Unknown album');
const showName = (t) => t.album || t.artist || t.path.split('/').slice(-2, -1)[0] || 'Unknown show';
const byAlbumOrder = (a, b) => (a.disc - b.disc) || (a.track - b.track) || cmp(a.path, b.path);
const total = (list) => fmt(list.reduce((n, t) => n + (t.duration || 0), 0));
const num = (n, word) => `${n} ${+n === 1 ? word.slice(0, -1) : word}`;
let toastTimer;
function toast(msg, keep) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); if (!keep) toastTimer = setTimeout(() => (t.hidden = true), 3500); }

function setLib(next, keepCard) {
  const openTodos = todos;
  lib = next; lib.state = lib.state || { positions: {} }; lib.state.positions = lib.state.positions || {}; lib.state.books = lib.state.books || {}; lib.coverDirs = new Set(lib.coverDirs || []); lib.artistImages = lib.artistImages || {}; lib.todo = lib.todo || {}; if (!Array.isArray(lib.todo.dismissed)) lib.todo.dismissed = []; lib.replace = (Array.isArray(lib.replace) ? lib.replace : []).filter((e) => e && Array.isArray(e.paths)); todos = null;
  byPath = new Map(lib.tracks.map((t) => [t.path, t]));
  if (keepCard) { todos = openTodos; todoStale = true; }   // the list behind the open card is rebuilt with the next card
  renderPlaylistsNav(); if (!keepCard) render(); paintTodoCount(); paintReplaceCount(); restoreQueue();
}
const music = () => lib.tracks.filter((t) => t.kind === 'music');
const podcasts = () => lib.tracks.filter((t) => t.kind === 'podcast');
const audiobooks = () => lib.tracks.filter((t) => t.kind === 'audiobook');
function matches(t) {
  if (!query) return true;
  const q = query.toLowerCase();
  return [t.title, t.artist, t.album, t.albumArtist, t.genre].some((s) => (s || '').toLowerCase().includes(q));
}

/* ---------- navigation ---------- */
function go(name, arg, push = true) {
  if (push && (view.name !== name || view.arg !== arg)) backStack.push(view);
  view = { name, arg }; selection.clear(); anchor = -1; render(); $('content').scrollTop = 0;
}
function goRoot(name, arg) { backStack = []; go(name, arg, false); }
$('back').addEventListener('click', () => { const v = backStack.pop(); if (v) go(v.name, v.arg, false); });
document.querySelectorAll('.nav[data-view]').forEach((b) => b.addEventListener('click', () => goRoot(b.dataset.view)));

function renderPlaylistsNav() {
  const box = $('playlist-nav'); box.replaceChildren();
  for (const p of lib.playlists) box.append(h('button', { class: 'nav', 'data-pl': p.file, onclick: () => goRoot('playlist', p.file) }, p.name));
  box.querySelectorAll('.nav').forEach(decorateNav);
  markNav();
}
function markNav() {
  $('sync-chip').classList.toggle('active', (backStack[0] || view).name === 'device');
  document.querySelectorAll('.nav').forEach((b) => {
    const root = backStack[0] || view;
    b.classList.toggle('active', b.dataset.view ? b.dataset.view === root.name : (root.name === 'playlist' && b.dataset.pl === root.arg));
  });
}

/* ---------- rendering ---------- */
function setHead(title, sub, actions = []) {
  $('title').textContent = title; $('subtitle').textContent = sub || '';
  $('head-actions').replaceChildren(...actions); $('back').hidden = backStack.length === 0; markNav();
  $('head-ic').replaceChildren(placeIcon((backStack[0] || view).name, 20));
}
function artBox(t, size, letter) {
  const box = h('div', { class: 'art' }, (letter || '?').slice(0, 1).toUpperCase());
  if (t) {
    const img = h('img', { loading: 'lazy', alt: '', src: artUrl(t, size) });
    img.addEventListener('load', () => img.classList.add('ready')); img.addEventListener('error', () => img.remove());
    box.append(img);
  }
  return box;
}
const artistKey = (name) => String(name).replace(/[\/\\:*?"<>|]/g, '').trim().slice(0, 80).toLowerCase();
function artistBox(name, ts, size) {
  const v = lib.artistImages[artistKey(name)];
  if (!v) return artBox(ts.find((t) => t.hasArt) || ts[0], size, name);
  const box = h('div', { class: 'art round' }, name.slice(0, 1).toUpperCase());
  const img = h('img', { loading: 'lazy', alt: '', src: `music://artist/${encodeURIComponent(artistKey(name))}?v=${Math.round(v)}` });
  img.addEventListener('load', () => img.classList.add('ready')); img.addEventListener('error', () => img.remove()); box.append(img);
  return box;
}
function empty(title, text) { return h('div', { class: 'empty' }, h('h2', {}, title), text); }

function render() {
  renderRows = null;
  const c = $('content');
  if (!lib.root && view.name !== 'settings') {
    setHead('Welcome', '');
    c.replaceChildren(empty('Choose your music folder', 'Pick the folder that holds your music, for example the share on your NAS. Tags, covers and playlists are read from and written to the files in that folder.'), h('div', { class: 'empty' }, h('button', { class: 'solid', onclick: choose }, 'Choose folder')));
    return;
  }
  ({ albums: vAlbums, artists: vArtists, artist: vArtist, album: vAlbum, tracks: vTracks, shows: vShows, show: vShow, episodes: vEpisodes, books: vBooks, book: vBook, playlist: vPlaylist, device: vDevice, todo: vTodo, replace: vReplace, cd: vCd, settings: vSettings }[view.name] || vAlbums)(c);
}

function groupAlbums(list) {
  const map = new Map();
  for (const t of list) {
    const key = albumArtist(t) + '\u0000' + albumName(t);
    if (!map.has(key)) map.set(key, { key, artist: albumArtist(t), album: albumName(t), tracks: [] });
    map.get(key).tracks.push(t);
  }
  const out = [...map.values()];
  for (const a of out) { a.tracks.sort(byAlbumOrder); a.year = Math.max(0, ...a.tracks.map((t) => t.year || 0)); a.cover = a.tracks.find((t) => t.hasArt) || a.tracks[0]; }
  return out;
}
function albumGrid(albums, showArtist = true) {
  return h('div', { class: 'grid' }, albums.map((a) => h('button', { class: 'card', onclick: () => go('album', a.key), oncontextmenu: (e) => groupMenu(e, a.tracks) },
    artBox(a.cover, 320, a.album), h('div', { class: 't' }, a.album), h('div', { class: 's' }, showArtist ? a.artist : (a.year || `${num(a.tracks.length, 'tracks')}`)))));
}
function vAlbums(c) {
  const albums = groupAlbums(music().filter(matches)).sort((a, b) => cmp(a.artist, b.artist) || cmp(a.album, b.album));
  setHead('Albums', `${num(albums.length, 'albums')}`);
  c.replaceChildren(albums.length ? albumGrid(albums) : empty('No music found', 'This folder has no MP3 or FLAC files yet, or nothing matches your search.'));
}
function vArtists(c) {
  const map = new Map();
  for (const t of music().filter(matches)) { const k = albumArtist(t); if (!map.has(k)) map.set(k, []); map.get(k).push(t); }
  const artists = [...map.entries()].sort((a, b) => cmp(a[0], b[0]));
  setHead('Artists', `${artists.length} artists`);
  c.replaceChildren(artists.length ? h('div', { class: 'grid' }, artists.map(([name, ts]) => h('button', { class: 'card', onclick: () => go('artist', name), oncontextmenu: (e) => groupMenu(e, ts) },
    artistBox(name, ts, 320), h('div', { class: 't' }, name), h('div', { class: 's' }, `${num(new Set(ts.map(albumName)).size, 'albums')}`)))) : empty('No artists', 'Nothing matches.'));
}
function vArtist(c) {
  const ts = music().filter((t) => albumArtist(t) === view.arg);
  const albums = groupAlbums(ts).sort((a, b) => (a.year - b.year) || cmp(a.album, b.album));
  setHead(view.arg, `${num(albums.length, 'albums')}, ${num(ts.length, 'tracks')}`, [h('button', { class: 'solid', onclick: () => playList(albums.flatMap((a) => a.tracks), 0) }, 'Play all')]);
  c.replaceChildren(albumGrid(albums, false));
}
function vAlbum(c) {
  const a = groupAlbums(music()).find((x) => x.key === view.arg);
  if (!a) return go('albums', null, false);
  setHead(a.album, `${a.artist}${a.year ? ' · ' + a.year : ''} · ${num(a.tracks.length, 'tracks')} · ${total(a.tracks)}`, [
    h('button', { class: 'solid', onclick: () => playList(a.tracks, 0) }, 'Play'),
    h('button', { class: 'ghost', onclick: () => editTags(a.tracks) }, 'Edit album')]);
  c.replaceChildren(h('div', { class: 'album-head' }, artBox(a.cover, 600, a.album)), trackList(a.tracks, { number: 'track' }));
}
function vTracks(c) {
  const ts = music().filter(matches).sort((a, b) => cmp(albumArtist(a), albumArtist(b)) || cmp(a.album, b.album) || byAlbumOrder(a, b));
  setHead('Tracks', `${num(ts.length, 'tracks')} · ${total(ts)}`, ts.length ? [h('button', { class: 'solid', onclick: () => playList(ts, 0) }, 'Play all')] : []);
  c.replaceChildren(ts.length ? trackList(ts) : empty('No tracks', 'Nothing matches.'));
}
function vShows(c) {
  const map = new Map();
  for (const t of podcasts().filter(matches)) { const k = showName(t); if (!map.has(k)) map.set(k, []); map.get(k).push(t); }
  const shows = [...map.entries()].sort((a, b) => cmp(a[0], b[0]));
  setHead('Shows', `${shows.length} shows`);
  c.replaceChildren(shows.length ? h('div', { class: 'grid' }, shows.map(([name, ts]) => h('button', { class: 'card', onclick: () => go('show', name), oncontextmenu: (e) => groupMenu(e, ts) },
    artBox(ts.find((t) => t.hasArt) || ts[0], 320, name), h('div', { class: 't' }, name), h('div', { class: 's' }, `${num(ts.length, 'episodes')}`)))) :
    empty('No podcasts yet', `Anything inside a top-level folder called "${lib.podcastFolder}" or tagged with the genre "Podcast" shows up here, kept apart from your music.`));
}
const newestFirst = (a, b) => b.mtime - a.mtime;
function vShow(c) {
  const ts = podcasts().filter((t) => showName(t) === view.arg).sort(newestFirst);
  setHead(view.arg, `${num(ts.length, 'episodes')} · ${total(ts)}`, [h('button', { class: 'ghost', onclick: () => editTags(ts) }, 'Edit show')]);
  c.replaceChildren(trackList(ts, { podcast: true }));
}
function vEpisodes(c) {
  const ts = podcasts().filter(matches).sort(newestFirst);
  setHead('Episodes', `${num(ts.length, 'episodes')}`);
  c.replaceChildren(ts.length ? trackList(ts, { podcast: true }) : empty('No episodes', 'Nothing here yet.'));
}
function vBooks(c) {
  const books = groupAlbums(audiobooks().filter(matches)).sort((a, b) => cmp(a.artist, b.artist) || cmp(a.album, b.album));
  setHead('Audiobooks', `${books.length} ${books.length === 1 ? 'book' : 'books'}`);
  c.replaceChildren(books.length ? h('div', { class: 'grid' }, books.map((a) => h('button', { class: 'card', onclick: () => go('book', a.key), oncontextmenu: (e) => groupMenu(e, a.tracks) },
    artBox(a.cover, 320, a.album), h('div', { class: 't' }, a.album), h('div', { class: 's' }, `${a.artist} · ${total(a.tracks)}`)))) :
    empty('No audiobooks yet', `Anything inside a top-level folder called "${lib.audiobookFolder}" or tagged with the genre "Audiobook" shows up here. The app remembers where you stopped in every chapter.`));
}
function vBook(c) {
  const a = groupAlbums(audiobooks()).find((x) => x.key === view.arg);
  if (!a) return go('books', null, false);
  const last = lib.state.books[a.key]; const at = Math.max(0, a.tracks.findIndex((t) => t.path === last));
  const doneN = a.tracks.filter((t) => (lib.state.positions[t.path] || {}).done).length;
  setHead(a.album, `${a.artist} · ${num(a.tracks.length, 'chapters')} · ${total(a.tracks)} · ${doneN} of ${a.tracks.length} finished`, [
    h('button', { class: 'solid', onclick: () => playList(a.tracks, at) }, last ? `Continue chapter ${at + 1}` : 'Start'),
    last ? h('button', { class: 'ghost', onclick: () => { a.tracks.forEach((t) => delete lib.state.positions[t.path]); delete lib.state.books[a.key]; saveState(); playList(a.tracks, 0); render(); } }, 'From the beginning') : null,
    h('button', { class: 'ghost', onclick: () => editTags(a.tracks) }, 'Edit book')]);
  c.replaceChildren(h('div', { class: 'album-head' }, artBox(a.cover, 600, a.album)), trackList(a.tracks, { book: true, number: 'track' }));
}
function vPlaylist(c) {
  const p = lib.playlists.find((x) => x.file === view.arg);
  if (!p) return goRoot('albums');
  const ts = p.items.map((rel) => byPath.get(rel) || { path: rel, title: rel.split('/').pop(), artist: '', album: 'File not found', duration: 0, missing: true });
  const ok = ts.filter((t) => !t.missing);
  setHead(p.name, `${num(ts.length, 'tracks')} · ${total(ok)}`, [
    h('button', { class: 'solid', onclick: () => playList(ok, 0) }, 'Play'),
    h('button', { class: 'ghost', onclick: () => renamePlaylist(p) }, 'Rename'),
    h('button', { class: 'ghost danger', onclick: () => deletePlaylist(p) }, 'Delete')]);
  c.replaceChildren(ts.length ? trackList(ts, { playlist: p }) : empty('Empty playlist', 'Right-click any track, album or artist and choose "Add to playlist".'));
}

/* ---------- virtual track list ---------- */
const listSort = {};   // remembered per view: { key, dir }
function trackList(base, opts = {}) {
  const prog = opts.podcast || opts.book;
  const sortId = view.name + '|' + (view.arg || '');
  const sort = opts.playlist ? null : listSort[sortId];
  const status = (t) => { const p = lib.state.positions[t.path]; return p && p.done ? 2 : p && p.t > 5 ? 1 : 0; };
  const keys = { title: (t) => t.title, artist: (t) => (opts.podcast ? showName(t) : t.artist), album: (t) => (prog ? status(t) : t.album), time: (t) => t.duration || 0 };
  let list = base;
  if (sort && keys[sort.key]) {
    const get = keys[sort.key];
    list = [...base].sort((a, b) => { const x = get(a), y = get(b); return (typeof x === 'number' ? x - y : cmp(x, y)) * sort.dir; });
  }
  if (selection.size && rows !== list) {   // same page, new list: keep the selection on the same tracks, not on the same row numbers
    const at = new Map(); list.forEach((t, i) => at.has(t.path) || at.set(t.path, i));
    selection = new Set([...selection].map((i) => (rows[i] && list[i] && list[i].path === rows[i].path ? i : rows[i] ? at.get(rows[i].path) : undefined)).filter((i) => i !== undefined)); anchor = -1;
  }
  rows = list;
  const space = h('div', { class: 'vspace' });
  space.style.height = list.length * ROW + 'px';
  const col = (key, label, cls) => {
    if (opts.playlist) return h('div', { class: cls || '' }, label);
    const active = sort && sort.key === key;
    const arrows = h('span', { class: 'arrows' }, h('i', { class: 'up' + (active && sort.dir === 1 ? ' on' : '') }), h('i', { class: 'down' + (active && sort.dir === -1 ? ' on' : '') }));
    return h('button', { class: 'sort ' + (cls || '') + (active ? ' active' : ''), title: active ? (sort.dir === 1 ? 'Sorted A to Z. Click for Z to A.' : 'Sorted Z to A. Click to reset.') : 'Sort by ' + label.toLowerCase(),
      onclick: () => { if (!active) listSort[sortId] = { key, dir: 1 }; else if (sort.dir === 1) listSort[sortId] = { key, dir: -1 }; else delete listSort[sortId]; selection.clear(); anchor = -1; render(); } }, label, arrows);
  };
  const head = h('div', { class: 'list-head' },
    opts.playlist ? h('div', { class: 'n' }, '#') : h('button', { class: 'sort n' + (sort ? '' : ' active'), title: 'Original order', onclick: () => { delete listSort[sortId]; selection.clear(); render(); } }, '#'),
    col('title', 'Title'), col('artist', opts.podcast ? 'Show' : opts.book ? 'Author' : 'Artist'), col('album', prog ? 'Status' : 'Album'), col('time', 'Time', 'len'));
  const wrap = h('div', {}, head, space);
  const c = $('content');
  renderRows = () => {
    const top = c.scrollTop - space.offsetTop;
    const first = Math.max(0, Math.floor(top / ROW) - 8), last = Math.min(list.length, Math.ceil((top + c.clientHeight) / ROW) + 8);
    const frag = [];
    const cur = queue[qi];
    for (let i = first; i < last; i++) {
      const t = list[i];
      const pos = lib.state.positions[t.path];
      const third = opts.podcast || opts.book ? (pos && pos.done ? (opts.book ? 'Finished' : 'Played') : pos && pos.t > 5 ? `${fmt(pos.t)} in` : (opts.book ? '' : 'New')) : t.album;
      const el = h('div', { class: 'tr' + (selection.has(i) ? ' sel' : '') + (cur && cur.path === t.path ? ' playing' : '') + (t.missing ? ' missing' : '') },
        h('div', { class: 'n' }, String(opts.number === 'track' && t.track && !sort ? t.track : i + 1)),
        h('div', { class: 'ti' }, t.title, t.format === 'flac' ? h('span', { class: 'badge' }, 'flac') : null),
        h('div', { class: 'd' }, opts.podcast ? showName(t) : t.artist), h('div', { class: 'd' }, third), h('div', { class: 'len' }, t.duration ? fmt(t.duration) : ''));
      el.style.top = i * ROW + 'px';
      el.addEventListener('click', (e) => clickRow(i, e));
      el.addEventListener('dblclick', () => { if (!t.missing) playList(list.filter((x) => !x.missing), list.filter((x) => !x.missing).indexOf(t)); });
      el.addEventListener('contextmenu', (e) => { if (!selection.has(i)) { selection = new Set([i]); anchor = i; renderRows(); } rowMenu(e, opts); });
      frag.push(el);
    }
    space.replaceChildren(...frag);
  };
  requestAnimationFrame(() => renderRows && renderRows());
  return wrap;
}
$('content').addEventListener('scroll', () => renderRows && renderRows());
window.addEventListener('resize', () => renderRows && renderRows());
function clickRow(i, e) {
  if (e.shiftKey && anchor >= 0) { selection = new Set(); for (let k = Math.min(anchor, i); k <= Math.max(anchor, i); k++) selection.add(k); }
  else if (e.ctrlKey || e.metaKey) { selection.has(i) ? selection.delete(i) : selection.add(i); anchor = i; }
  else { selection = new Set([i]); anchor = i; }
  renderRows();
}
const selected = () => [...selection].sort((a, b) => a - b).map((i) => rows[i]).filter((t) => t && !t.missing);

/* ---------- context menus ---------- */
function openMenu(e, items) {
  e.preventDefault();
  const m = $('menu'); m.replaceChildren(); m.style.minWidth = '';
  for (const it of items) {
    if (!it) continue;
    if (it === '-') m.append(h('div', { class: 'sep' }));
    else if (it.label && !it.run) m.append(h('div', { class: 'lbl' }, it.label));
    else m.append(h('button', { class: it.danger ? 'danger' : 'on' in it ? 'pick' : '', onclick: () => { m.hidden = true; it.run(); } }, it.label, it.on ? icon('check', 15) : null));
  }
  m.hidden = false;
  m.style.left = Math.min(e.clientX, innerWidth - m.offsetWidth - 8) + 'px';
  m.style.top = Math.min(e.clientY, innerHeight - m.offsetHeight - 8) + 'px';
  clampMenu();
}
/* a menu never slides under the window header */
function clampMenu() { const m = $('menu'), top = $('titlebar').offsetHeight + 6; if (parseFloat(m.style.top) < top) m.style.top = top + 'px'; }
$('menu').addEventListener('keydown', (e) => {   // arrows move, Enter picks, Escape closes only the menu
  e.stopPropagation();
  const list = [...$('menu').querySelectorAll('button')], i = list.indexOf(document.activeElement);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length].focus(); }
  else if (e.key === 'Escape') { $('menu').hidden = true; if (menuFrom) menuFrom.focus(); }
});
let menuFrom = null;
/* drawn dropdown, used instead of the browser's own. options: [value, label] or a heading { label } */
function dropdown(options, value, onpick, cls = '') {
  const label = h('span', { class: 'dd-t' }), el = h('button', { class: 'dd ' + cls, type: 'button', 'aria-haspopup': 'menu' }, label, icon('down', 14));
  el.set = (o, v) => { options = o; value = v; const hit = options.find((x) => Array.isArray(x) && x[0] === v); label.textContent = hit ? hit[1] : ''; };
  el.addEventListener('click', (e) => {
    e.stopPropagation(); e.preventDefault();
    const r = el.getBoundingClientRect(); menuFrom = el;
    openMenu({ preventDefault() {}, clientX: r.left, clientY: r.bottom + 6 }, options.map((o) => (Array.isArray(o) ? { label: o[1], on: o[0] === value, run: () => { el.set(options, o[0]); onpick(o[0]); el.focus(); } } : o)));
    const m = $('menu'), cur = m.querySelector('.pick .ic'); m.style.minWidth = Math.max(190, r.width) + 'px';
    if (r.bottom + 6 + m.offsetHeight > innerHeight) m.style.top = r.top - m.offsetHeight - 6 + 'px';
    clampMenu();
    (cur ? cur.closest('button') : m.querySelector('button')).focus();
  });
  el.set(options, value); return el;
}
/* switch between a few choices, the highlight glides */
function viewSwitch(options, value, onpick) {
  const el = h('div', { class: 'views' }, h('i', {}), options.map(([v, l]) => h('button', { type: 'button', onclick: () => { paint(v); onpick(v); } }, l)));
  const paint = (v) => { const i = options.findIndex((o) => o[0] === v); el.style.setProperty('--i', i); [...el.querySelectorAll('button')].forEach((b, k) => b.setAttribute('aria-pressed', k === i)); };
  el.style.setProperty('--n', options.length); paint(value); return el;
}
document.addEventListener('click', () => ($('menu').hidden = true));
window.addEventListener('blur', () => ($('menu').hidden = true));
const playlistItems = (ts) => [{ label: 'Add to playlist' }, ...lib.playlists.map((p) => ({ label: p.name, run: () => addToPlaylist(p, ts) })), { label: 'New playlist…', run: () => newPlaylist(ts) }];
function groupMenu(e, ts) {
  openMenu(e, [{ label: 'Play', run: () => playList([...ts].sort(byAlbumOrder), 0) }, { label: 'Play next', run: () => playNext(ts) }, '-', ...playlistItems(ts), '-', { label: 'Add to device sync', run: () => addToDevice(ts) }, { label: `Edit tags (${ts.length})…`, run: () => editTags(ts) }, '-', replaceItem(ts), { label: 'Delete from library…', danger: true, run: () => deleteTracks(ts) }]);
}
function rowMenu(e, opts) {
  const ts = selected(); if (!ts.length && !opts.playlist) return;
  const idx = [...selection].sort((a, b) => a - b);
  openMenu(e, [
    ts.length && { label: 'Play', run: () => playList(ts, 0) }, ts.length && { label: 'Play next', run: () => playNext(ts) }, '-',
    ...playlistItems(ts), '-',
    ts.length && { label: ts.length > 1 ? `Edit tags (${ts.length})…` : 'Edit tags…', run: () => editTags(ts) },
    ts.length && ts.some((t) => t.kind !== 'music') && { label: 'Mark as music', run: () => markKind(ts, 'music') },
    ts.length && ts.some((t) => t.kind !== 'podcast') && { label: 'Mark as podcast', run: () => markKind(ts, 'podcast') },
    ts.length && ts.some((t) => t.kind !== 'audiobook') && { label: 'Mark as audiobook', run: () => markKind(ts, 'audiobook') },
    (opts.podcast || opts.book) && { label: 'Mark as not played', run: () => { ts.forEach((t) => delete lib.state.positions[t.path]); saveState(); renderRows(); } },
    ts.length && '-', ts.length && replaceItem(ts), ts.length && { label: 'Delete from library…', danger: true, run: () => deleteTracks(ts) },
    opts.playlist && '-',
    opts.playlist && { label: 'Move up', run: () => movePl(opts.playlist, idx, -1) },
    opts.playlist && { label: 'Move down', run: () => movePl(opts.playlist, idx, 1) },
    opts.playlist && { label: 'Remove from playlist', danger: true, run: () => updatePl(opts.playlist, opts.playlist.items.filter((_, i) => !selection.has(i))) }
  ]);
}

/* ---------- modal ---------- */
function modal(...kids) { $('modal-box').replaceChildren(...kids); $('modal').hidden = false; const f = $('modal-box').querySelector('input[type=text]'); if (f) { f.focus(); f.select(); } }
const closeModal = () => ($('modal').hidden = true);
$('modal').addEventListener('mousedown', (e) => { if (e.target === $('modal')) closeModal(); });
function ask(title, text, value, okLabel, cb) {
  const input = value == null ? null : h('input', { type: 'text', class: 'field', value });
  const ok = () => { closeModal(); cb(input ? input.value : true); };
  if (input) input.addEventListener('keydown', (e) => e.key === 'Enter' && ok());
  modal(h('h2', {}, title), h('p', {}, text || ''), input, h('div', { class: 'modal-actions' }, h('button', { class: 'ghost', onclick: closeModal }, 'Cancel'), h('button', { class: 'solid', onclick: ok }, okLabel)));
}

/* ---------- playlists ---------- */
async function updatePl(p, items, name) {
  try { lib.playlists = await api.savePlaylist(name || p.name, items, p.file); }
  catch (e) { toast('Could not save playlist: ' + e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); return false; }
  const file = (name || p.name).replace(/[\/\\:*?"<>|]/g, '').trim().slice(0, 80) + '.m3u8';
  if (view.name === 'playlist' && view.arg === p.file) view.arg = file;
  if (backStack[0] && backStack[0].name === 'playlist' && backStack[0].arg === p.file) backStack[0].arg = file;
  await freshSelection(); selection.clear(); renderPlaylistsNav(); render(); return true;
}
let plChain = Promise.resolve();   // one after the other, always on top of the latest list
function addToPlaylist(p, ts) { plChain = plChain.then(async () => { const now = lib.playlists.find((x) => x.file === p.file) || p; if (await updatePl(now, [...now.items, ...ts.map((t) => t.path)])) toast(`Added ${ts.length} to ${p.name}`); }); }
function newPlaylist(ts = []) {
  ask('New playlist', 'Saved as a .m3u8 file in the Playlists folder of your library.', 'New playlist', 'Create', async (name) => {
    if (!name.trim()) return;
    if (lib.playlists.some((p) => p.name.toLowerCase() === name.trim().toLowerCase())) return toast('A playlist with that name already exists');
    try { lib.playlists = await api.savePlaylist(name, ts.map((t) => t.path), null); } catch (e) { return toast('Could not create playlist: ' + e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
    renderPlaylistsNav(); const p = lib.playlists.find((x) => x.name === name.replace(/[\/\\:*?"<>|]/g, '').trim().slice(0, 80)); if (p) goRoot('playlist', p.file);
  });
}
$('new-playlist').addEventListener('click', () => lib.root && newPlaylist());
function renamePlaylist(p) { ask('Rename playlist', '', p.name, 'Rename', (name) => { if (name.trim() && name.trim() !== p.name) updatePl(p, p.items, name); }); }
function deletePlaylist(p) { ask(`Delete "${p.name}"?`, 'Only the playlist file is deleted. Your music stays where it is.', null, 'Delete', async () => { lib.playlists = await api.deletePlaylist(p.file); renderPlaylistsNav(); goRoot('albums'); }); }
function movePl(p, idx, dir) {
  const items = [...p.items]; const order = dir < 0 ? idx : [...idx].reverse(); const moved = new Set();
  for (const i of order) { const j = i + dir; if (j < 0 || j >= items.length || moved.has(j)) { moved.add(i); continue; } [items[i], items[j]] = [items[j], items[i]]; moved.add(j); }
  const keep = moved; updatePl(p, items).then((ok) => { if (!ok) return; selection = keep; anchor = -1; renderRows && renderRows(); });
}

/* ---------- tag editing ---------- */
const FIELDS = [['title', 'Title'], ['artist', 'Artist'], ['albumArtist', 'Album artist'], ['album', 'Album'], ['genre', 'Genre']];
function editTags(ts) {
  ts = ts.filter((t) => !t.missing); if (!ts.length) return;
  const many = ts.length > 1; const dirty = new Set(); const inputs = {}; let cover = null;
  const common = (k) => (ts.every((t) => String(t[k] || '') === String(ts[0][k] || '')) ? String(ts[0][k] || '') : null);
  const field = (k, type = 'text') => {
    const v = common(k);
    const el = h('input', { type: 'text', inputmode: type === 'number' ? 'numeric' : null, value: v === '0' && type === 'number' ? '' : (v || ''), placeholder: v == null ? 'Multiple values' : '' });
    el.addEventListener('input', () => dirty.add(k)); inputs[k] = el; return el;
  };
  const form = h('div', { class: 'form' });
  for (const [k, label] of FIELDS) { if (many && k === 'title') continue; form.append(h('label', {}, label), field(k)); }
  form.append(h('label', {}, many ? 'Disc / Year' : 'Track / Disc / Year'), h('div', { class: 'three' }, many ? null : field('track', 'number'), field('disc', 'number'), field('year', 'number')));
  const preview = h('img', { alt: '', src: artUrl(ts.find((t) => t.hasArt) || ts[0], 160) }); preview.addEventListener('error', () => (preview.style.visibility = 'hidden'));
  const coverNote = h('span', { class: 's' }, '');
  form.append(h('label', {}, 'Cover'), h('div', { class: 'cover-row' }, preview,
    h('button', { class: 'ghost', onclick: async () => { const p = await api.pickImage(); if (!p) return; try { const img = await toJpeg(new Blob([await api.readImage(p)])); cover = img.bytes; preview.src = img.url; preview.style.visibility = ''; coverNote.textContent = `${Math.round(img.bytes.length / 1024)} KB after compression`; } catch (e) { toast('That image could not be read'); } } }, 'Choose image'),
    h('button', { class: 'ghost', onclick: () => { cover = 'remove'; coverNote.textContent = 'Cover will be removed'; preview.style.visibility = 'hidden'; } }, 'Remove'), coverNote));
  const save = async () => {
    const fields = {}; for (const k of dirty) fields[k] = inputs[k].value.trim();
    if (!dirty.size && !cover) return closeModal();
    const odd = [['track', 'Track'], ['disc', 'Disc'], ['year', 'Year']].find(([k]) => fields[k] && !/^\d{1,4}(\s*\/\s*\d{1,4})?$/.test(fields[k]));
    if (odd) { toast(`${odd[1]} has to be a number`); return inputs[odd[0]].focus(); }
    // close right away and save in the background: a big file on a network drive can take a minute or two
    closeModal(); const big = ts.reduce((n, t) => n + t.size, 0) > 60e6;
    toast(`Saving ${ts.length} ${ts.length === 1 ? 'file' : 'files'}…${big ? ' Large files on a network drive can take a minute or two.' : ''}`, true);
    const paths = ts.map((t) => t.path);
    busySaves++;
    let res = await api.writeTags(paths, fields, cover === 'remove' ? 'remove' : null).catch((e) => [{ ok: false, error: e.message }]);
    if (cover && cover !== 'remove' && res.every((r) => r.ok)) res = await api.setCover(paths, cover).catch((e) => [{ ok: false, error: e.message }]);
    busySaves--;
    const bad = res.filter((r) => !r.ok);
    for (const r of res) if (r.ok) { const i = lib.tracks.findIndex((t) => t.path === r.path); if (i >= 0) lib.tracks[i] = r.track; byPath.set(r.path, r.track); }
    queue = queue.map((t) => byPath.get(t.path) || t); showNow(); await freshSelection();
    if (view.name === 'album' && ('album' in fields || 'albumArtist' in fields || 'artist' in fields) && res[0] && res[0].ok) view.arg = albumArtist(res[0].track) + '\u0000' + albumName(res[0].track);
    if (view.name === 'show' && res[0] && res[0].ok) view.arg = showName(res[0].track);
    render();
    toast(bad.length ? `${bad.length} file(s) could not be written: ${bad[0].error}` : `Saved ${res.length} file(s)`);
  };
  const btn = h('button', { class: 'solid', onclick: save }, 'Save to files');
  modal(h('h2', {}, many ? `Edit ${num(ts.length, 'tracks')}` : 'Edit tags'), h('p', {}, many ? 'Only the fields you change are written. Everything else stays as it is.' : ts[0].path), form,
    h('div', { class: 'modal-actions' }, h('button', { class: 'ghost', onclick: closeModal }, 'Cancel'), btn));
}
async function markKind(ts, kind) {
  busySaves++;
  let res; try { res = await api.writeTags(ts.map((t) => t.path), { genre: { music: '', podcast: 'Podcast', audiobook: 'Audiobook' }[kind] }, null); } catch (e) { return toast('Could not save: ' + e.message); } finally { busySaves--; }
  for (const r of res) if (r.ok) { const i = lib.tracks.findIndex((t) => t.path === r.path); if (i >= 0) lib.tracks[i] = r.track; byPath.set(r.path, r.track); }
  selection.clear(); render();
  const stuck = res.some((r) => r.ok && r.track.kind !== kind);
  toast(stuck ? 'Some files sit in the Podcasts or Audiobooks folder, and the folder decides' : `Marked ${res.filter((r) => r.ok).length} as ${kind}`);
}

/* ---------- player ---------- */
const audio = $('audio');
let saveTimer = 0, loadNo = 0;
const tryPlay = () => audio.play().catch((e) => { if (e.name !== 'AbortError') toast('Cannot play this file: ' + e.message); });   // AbortError: skipped before it started
function saveState() { api.saveState(lib.state); }
function playList(list, start) { if (!list.length) return; queue = [...list]; qi = Math.max(0, start); load(true); }
function playNext(ts) { if (qi < 0) return playList(ts, 0); queue.splice(qi + 1, 0, ...ts); toast(`${ts.length} playing next`); }
function load(autoplay) {
  const t = queue[qi]; if (!t) return;
  const no = ++loadNo;   // a spot remembered for one track must never be applied to the next
  audio.src = mediaUrl(t.path);
  const pos = lib.state.positions[t.path];
  const resume = t.kind !== 'music' && pos && !pos.done && pos.t > 10 ? pos.t : 0;
  if (t.kind === 'audiobook') { lib.state.books[albumArtist(t) + '\u0000' + albumName(t)] = t.path; saveState(); }
  audio.addEventListener('loadedmetadata', () => { if (no === loadNo && resume && resume < audio.duration - 15) audio.currentTime = resume; }, { once: true });
  applySpeed();
  if (autoplay) tryPlay();
  showNow(); renderRows && renderRows(); saveQueue();
}
/* podcasts and audiobooks can play faster, music never does */
function applySpeed() { const t = queue[qi], r = t && t.kind !== 'music' ? prefs.speed : 1; audio.defaultPlaybackRate = r; audio.playbackRate = r; }
/* the queue and the spot in the song survive closing the app */
let queueBack = false;
function saveQueue() {
  if (!queueBack) return;
  try { if (!prefs.resume || qi < 0) localStorage.removeItem('lastQueue'); else { const from = Math.max(0, qi - 200); localStorage.setItem('lastQueue', JSON.stringify({ p: queue.slice(from, from + 1000).map((t) => t.path), i: qi - from, t: Math.floor(audio.currentTime || 0) })); } } catch {}
}
function restoreQueue() {
  if (queueBack || !lib.tracks.length) return; queueBack = true;
  let q = null; try { q = prefs.resume && JSON.parse(localStorage.getItem('lastQueue') || 'null'); } catch {}
  const cur = q && Array.isArray(q.p) && byPath.get(q.p[q.i]); if (!cur || qi >= 0) return;
  queue = q.p.map((x) => byPath.get(x)).filter(Boolean); qi = queue.indexOf(cur); load(false);
  const no = loadNo;
  if (cur.kind === 'music' && q.t > 3) audio.addEventListener('loadedmetadata', () => { if (no === loadNo && q.t < audio.duration - 3) audio.currentTime = q.t; }, { once: true });
}
window.addEventListener('beforeunload', saveQueue);
function showNow() {
  const t = queue[qi];
  $('now-title').textContent = t ? t.title : 'Nothing playing';
  $('now-artist').textContent = t ? [t.kind === 'podcast' ? showName(t) : t.kind === 'audiobook' ? albumArtist(t) : t.artist, t.kind === 'podcast' ? '' : t.album].filter(Boolean).join(' · ') : '';
  const img = $('now-art'), glow = $('glow');
  if (t) {
    const url = artUrl(t, 160);
    img.onerror = () => { img.hidden = true; glow.classList.remove('on'); };
    img.onload = () => { img.hidden = false; glow.style.backgroundImage = `url("${url}")`; glow.classList.add('on'); };
    img.src = url;
  } else { img.hidden = true; glow.classList.remove('on'); }
  document.title = t ? `${t.title} · Music` : 'Music';
  $('tb-now').textContent = t ? [t.title, t.kind === 'podcast' ? showName(t) : t.artist].filter(Boolean).join('  ·  ') : '';
  if (typeof paintNow === 'function') paintNow();
  if (t) mediaInfo(t);
}
/* title and cover for the media controls of the desktop, the lock screen and media keys */
const mediaArt = { path: null, data: null };
async function mediaInfo(t) {
  if (!('mediaSession' in navigator)) return;
  const tell = () => { navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.kind === 'podcast' ? showName(t) : t.kind === 'audiobook' ? albumArtist(t) : t.artist, album: t.album, artwork: mediaArt.path === t.path && mediaArt.data ? [{ src: mediaArt.data, sizes: '512x512', type: 'image/jpeg' }] : [] }); };
  tell(); if (mediaArt.path === t.path) return;
  const data = await api.artData(t.path).catch(() => null);
  if (queue[qi] && queue[qi].path === t.path) { mediaArt.path = t.path; mediaArt.data = data; if (data) tell(); }
}
function step(dir, auto) {
  if (!queue.length) return;
  if (shuffle && dir > 0 && queue.length > 1) { let n; do n = Math.floor(Math.random() * queue.length); while (n === qi); qi = n; return load(true); }
  let n = qi + dir;
  if (n >= queue.length) { if (!repeat) { if (auto) { audio.pause(); audio.currentTime = 0; } return; } n = 0; }
  if (n < 0) n = 0;
  qi = n; load(true);
}
function remember(done) {
  const t = queue[qi]; if (!t || t.kind === 'music') return;
  if (done) lib.state.positions[t.path] = { t: 0, done: true };
  else if (audio.currentTime >= 1) lib.state.positions[t.path] = { t: Math.floor(audio.currentTime), done: false };
  else return;
  saveState();
}
$('play').addEventListener('click', toggle);
function toggle() { if (qi < 0) { if (rows.length) playList(rows.filter((t) => !t.missing), 0); return; } audio.paused ? tryPlay() : audio.pause(); }
$('prev').addEventListener('click', () => (audio.currentTime > 4 ? (audio.currentTime = 0) : step(-1)));
$('next').addEventListener('click', () => step(1));
$('shuffle').addEventListener('click', (e) => { shuffle = !shuffle; e.currentTarget.classList.toggle('on', shuffle); });
$('repeat').addEventListener('click', (e) => { repeat = !repeat; e.currentTarget.classList.toggle('on', repeat); });
audio.addEventListener('play', () => { document.querySelectorAll('.play').forEach((b) => b.classList.add('playing')); $('nowview').classList.add('playing'); });
audio.addEventListener('pause', () => { document.querySelectorAll('.play').forEach((b) => b.classList.remove('playing')); $('nowview').classList.remove('playing'); remember(false); saveQueue(); });
audio.addEventListener('ended', () => { remember(true); step(1, true); });
audio.addEventListener('error', () => { if (audio.src) toast('Cannot play this file'); });
let seeking = false;
audio.addEventListener('timeupdate', () => {
  if (!seeking && audio.duration) { $('seek').value = Math.round((audio.currentTime / audio.duration) * 1000); fillRange($('seek')); }
  if (typeof nvTick === 'function') nvTick();
  $('cur').textContent = fmt(audio.currentTime); $('dur').textContent = fmt(audio.duration || (queue[qi] || {}).duration);
  if (Date.now() - saveTimer > 10000) { saveTimer = Date.now(); remember(false); saveQueue(); }
});
audio.addEventListener('loadedmetadata', () => { $('dur').textContent = fmt(audio.duration); $('cur').textContent = fmt(audio.currentTime); });
const fillRange = (el) => el.style.setProperty('--p', ((el.value - el.min) / (el.max - el.min)) * 100 + '%');
$('seek').addEventListener('input', () => { seeking = true; fillRange($('seek')); });
$('seek').addEventListener('change', () => { if (audio.duration) audio.currentTime = ($('seek').value / 1000) * audio.duration; seeking = false; });
$('volume').addEventListener('input', () => { audio.volume = $('volume').value / 100; audio.muted = false; paintVolume(); try { localStorage.setItem('vol', $('volume').value); } catch {} });
$('mute').addEventListener('click', () => { audio.muted = !audio.muted; paintVolume(); });
function paintVolume() {
  const off = audio.muted || audio.volume === 0;
  fillRange($('volume')); $('mute').classList.toggle('muted', off);
  const full = document.querySelector('.nv-volpill input');   // the full-screen player's slider, if it has been built
  if (full) { full.value = $('volume').value; fillRange(full); document.querySelector('.nv-volbtn').classList.toggle('muted', off); }
}
try { const v = localStorage.getItem('vol'); if (v != null) $('volume').value = v; } catch {}
audio.volume = $('volume').value / 100; paintVolume();
/* ---------- equalizer: 10 bands + preamp, runs on the playback signal ---------- */
const EQ_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const EQ_PRESETS = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Bass boost': [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
  'Bass reducer': [-6, -5, -4, -2, 0, 0, 0, 0, 0, 0],
  'Treble boost': [0, 0, 0, 0, 0, 1, 2, 4, 5, 6],
  'Treble reducer': [0, 0, 0, 0, 0, -1, -2, -4, -5, -6],
  Loudness: [5, 4, 2, 0, -1, -1, 0, 2, 4, 5],
  Vocal: [-3, -2, -1, 1, 3, 4, 4, 2, 0, -1],
  'Spoken word': [-6, -4, -2, 1, 3, 4, 4, 2, 0, -3],
  Rock: [4, 3, 2, 0, -1, -1, 1, 3, 4, 4],
  Pop: [-1, 0, 2, 3, 4, 3, 1, 0, -1, -1],
  Jazz: [3, 2, 1, 2, -1, -1, 0, 1, 2, 3],
  Classical: [3, 2, 1, 0, 0, 0, -1, -1, 2, 3],
  Electronic: [5, 4, 1, 0, -2, 1, 0, 1, 4, 5],
  'Hip-hop': [5, 4, 2, 2, -1, -1, 1, 0, 2, 3],
  Acoustic: [3, 3, 2, 1, 1, 1, 2, 3, 2, 2],
  'Small speakers': [-8, 2, 5, 4, 1, 0, 0, 1, 2, 1]
};
let eq = { on: false, preset: 'Flat', gains: [...EQ_PRESETS.Flat], pre: 0, custom: {} };
try { const saved = JSON.parse(localStorage.getItem('eq') || 'null'); if (saved && Array.isArray(saved.gains) && saved.gains.length === 10) eq = Object.assign(eq, saved); } catch {}
const dB = (v) => (Number.isFinite(v) ? Math.max(-12, Math.min(12, v)) : 0);   // a damaged setting counts as 0 dB
eq.gains = eq.gains.map(dB); eq.pre = dB(eq.pre); eq.preset = String(eq.preset);
eq.custom = Object.fromEntries(Object.entries(eq.custom || {}).filter(([, c]) => c && Array.isArray(c.gains) && c.gains.length === 10).map(([k, c]) => [k, { gains: c.gains.map(dB), pre: dB(c.pre) }]));
let eqCtx = null, eqPre = null, eqBands = [], eqProbe = null;
function eqInit() {
  if (eqCtx) return;
  try {
    eqCtx = new AudioContext({ latencyHint: 'playback' });
    const src = eqCtx.createMediaElementSource(audio);
    eqPre = eqCtx.createGain();
    eqBands = EQ_FREQS.map((f, i) => { const b = eqCtx.createBiquadFilter(); b.type = i === 0 ? 'lowshelf' : i === 9 ? 'highshelf' : 'peaking'; b.frequency.value = f; b.Q.value = 1.41; return b; });
    [src, eqPre, ...eqBands, eqCtx.destination].reduce((a, b) => (a.connect(b), b));
    eqApply(); restoreOutput();
  } catch (e) { eqCtx = null; toast('Equalizer is not available: ' + e.message); }
}
function eqApply() {
  $('eq-btn').classList.toggle('on', eq.on);
  if (!eqCtx) return;
  const now = eqCtx.currentTime;
  eqBands.forEach((b, i) => b.gain.setTargetAtTime(eq.on ? eq.gains[i] : 0, now, 0.03));
  eqPre.gain.setTargetAtTime(eq.on ? Math.pow(10, eq.pre / 20) : 1, now, 0.03);
}
const eqSave = () => { try { localStorage.setItem('eq', JSON.stringify(eq)); } catch {} };
const eqAll = () => Object.assign({}, EQ_PRESETS, Object.fromEntries(Object.entries(eq.custom).map(([k, v]) => [k, v.gains])));
function eqCurve(cv) {
  const w = cv.width, hgt = cv.height, cx = cv.getContext('2d'), n = 160;
  const freqs = new Float32Array(n), mag = new Float32Array(n), ph = new Float32Array(n), db = new Float32Array(n);
  for (let i = 0; i < n; i++) freqs[i] = 20 * Math.pow(1000, i / (n - 1));
  if (eqCtx) {
    // separate, unconnected filters for drawing, so the live ones are never touched
    eqProbe = eqProbe || EQ_FREQS.map((f, i) => { const b = eqCtx.createBiquadFilter(); b.type = eqBands[i].type; b.frequency.value = f; b.Q.value = 1.41; return b; });
    for (const [i, b] of eqProbe.entries()) { b.gain.value = eq.on ? eq.gains[i] : 0; b.getFrequencyResponse(freqs, mag, ph); for (let k = 0; k < n; k++) db[k] += 20 * Math.log10(mag[k] || 1e-6); }
  }
  const y = (d) => hgt / 2 - (d / 15) * (hgt / 2 - 6);
  cx.clearRect(0, 0, w, hgt);
  const css = getComputedStyle(cv), acc = css.getPropertyValue('--accent').trim(), dim = css.getPropertyValue('--faint').trim();
  cx.strokeStyle = css.getPropertyValue('--line').trim(); cx.lineWidth = 1;
  for (const d of [-12, -6, 0, 6, 12]) { cx.beginPath(); cx.moveTo(0, y(d)); cx.lineTo(w, y(d)); cx.globalAlpha = d === 0 ? 1 : 0.5; cx.stroke(); }
  cx.globalAlpha = 1;
  const pts = [...db].map((d, i) => [(i / (n - 1)) * w, y(Math.max(-15, Math.min(15, d + (eq.on ? eq.pre : 0))))]);
  const fill = cx.createLinearGradient(0, 0, 0, hgt); fill.addColorStop(0, acc + '47'); fill.addColorStop(1, acc + '00');
  cx.beginPath(); cx.moveTo(0, hgt); for (const [px, py] of pts) cx.lineTo(px, py); cx.lineTo(w, hgt); cx.closePath(); cx.fillStyle = fill; cx.fill();
  cx.beginPath(); pts.forEach(([px, py], i) => (i ? cx.lineTo(px, py) : cx.moveTo(px, py))); cx.strokeStyle = eq.on ? acc : dim; cx.lineWidth = 2; cx.stroke();
}
function eqRender() {
  eqInit();
  const panel = $('eq-panel');
  const cv = h('canvas', { width: 1120, height: 220, class: 'eq-curve' });
  const dbTxt = (v) => (v > 0 ? '+' : '') + v;
  const redraw = () => requestAnimationFrame(() => eqCurve(cv));
  const sw = h('input', { type: 'checkbox', class: 'switch' }); sw.checked = eq.on;
  sw.addEventListener('change', () => { eq.on = sw.checked; eqApply(); eqSave(); panel.classList.toggle('off', !eq.on); redraw(); });
  const sel = dropdown([], '', (v) => load(v));
  const fillSel = () => {
    const mine = Object.keys(eq.custom), opts = [...(eq.preset === 'Custom' ? [['Custom', 'Custom']] : []), { label: 'Presets' }, ...Object.keys(EQ_PRESETS).map((k) => [k, k]), ...(mine.length ? [{ label: 'Yours' }, ...mine.map((k) => [k, k])] : [])];
    sel.set(opts, eq.preset); delBtn.hidden = !eq.custom[eq.preset];
  };
  const sliders = [];
  const band = (label, value, min, max, onset) => {
    const input = h('input', { type: 'range', class: 'range', min, max, step: 0.5, value }); const val = h('div', { class: 'eq-v' }, dbTxt(+value));
    const paint = () => { input.style.setProperty('--p', ((input.value - min) / (max - min)) * 100 + '%'); val.textContent = dbTxt(+input.value); };
    input.addEventListener('input', () => { onset(+input.value); paint(); eq.on = true; sw.checked = true; panel.classList.remove('off'); eqApply(); eqSave(); redraw(); });
    input.addEventListener('dblclick', () => { input.value = 0; input.dispatchEvent(new Event('input')); });
    paint();
    return { el: h('div', { class: 'eq-band' }, val, h('div', { class: 'eq-slot' }, input), h('div', { class: 'eq-f' }, label)), set: (v) => { input.value = v; paint(); } };
  };
  const pre = band('Pre', eq.pre, -12, 12, (v) => { eq.pre = v; });
  EQ_FREQS.forEach((f, i) => sliders.push(band(f >= 1000 ? f / 1000 + 'k' : String(f), eq.gains[i], -12, 12, (v) => { eq.gains[i] = v; if (eq.preset !== 'Custom') { eq.preset = 'Custom'; fillSel(); } })));
  const load = (name) => { const c = eq.custom[name]; eq.preset = name; eq.gains = [...(c ? c.gains : EQ_PRESETS[name])]; eq.pre = c ? c.pre : (name === 'Flat' ? 0 : -Math.max(0, ...eq.gains) / 2); sliders.forEach((sl, i) => sl.set(eq.gains[i])); pre.set(eq.pre); eq.on = true; sw.checked = true; panel.classList.remove('off'); eqApply(); eqSave(); fillSel(); redraw(); };
  const delBtn = h('button', { class: 'ghost', onclick: () => { delete eq.custom[eq.preset]; load('Flat'); } }, 'Delete');
  const saveBtn = h('button', { class: 'ghost', onclick: () => ask('Save preset', 'Saved on this computer.', eq.custom[eq.preset] ? eq.preset : 'My preset', 'Save', (name) => { name = name.trim().slice(0, 40); if (!name || EQ_PRESETS[name] || name === 'Custom') return toast('Pick another name'); eq.custom[name] = { gains: [...eq.gains], pre: eq.pre }; eq.preset = name; eqSave(); fillSel(); }) }, 'Save as');
  fillSel();
  panel.replaceChildren(
    h('div', { class: 'eq-head' }, h('div', { class: 'eq-title' }, 'Equalizer'), sw, h('span', { class: 'eq-sp' }), sel, saveBtn, delBtn, h('button', { class: 'ghost', onclick: () => load('Flat') }, 'Reset')),
    cv, h('div', { class: 'eq-bands' }, pre.el, h('div', { class: 'eq-div' }), sliders.map((x) => x.el)),
    h('div', { class: 'eq-foot' }, 'Double-click a slider to reset it. Presets lower the preamp a little so boosted bands do not distort.'));
  panel.classList.toggle('off', !eq.on); redraw();
}
$('eq-btn').addEventListener('click', (e) => { e.stopPropagation(); const p = $('eq-panel'); if (p.hidden) { eqRender(); p.hidden = false; } else p.hidden = true; });
document.addEventListener('mousedown', (e) => { const p = $('eq-panel'); if (!p.hidden && !p.contains(e.target) && !$('eq-btn').contains(e.target) && !$('menu').contains(e.target) && $('modal').hidden) p.hidden = true; });
audio.addEventListener('play', () => { if (eq.on) eqInit(); if (eqCtx && eqCtx.state === 'suspended') eqCtx.resume(); });
$('eq-btn').classList.toggle('on', eq.on);

/* audio output picker */
async function outputs() {
  try { return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput'); } catch { return []; }
}
const outName = (d) => (d.deviceId === 'default' ? 'System default' : d.label || 'Output ' + d.deviceId.slice(0, 6));
async function setOutput(d, quiet) {
  try { await audio.setSinkId(d.deviceId === 'default' ? '' : d.deviceId); if (eqCtx && eqCtx.setSinkId) await eqCtx.setSinkId(d.deviceId === 'default' ? '' : d.deviceId); } catch (e) { if (!quiet) toast('Could not switch output: ' + e.message); return false; }
  try { localStorage.setItem('output', d.deviceId === 'default' ? '' : outName(d)); } catch {}
  $('output').classList.toggle('on', d.deviceId !== 'default'); $('output').title = 'Audio output: ' + outName(d);
  const lab = document.querySelector('.nv-out span'); if (lab) lab.textContent = d.deviceId === 'default' ? 'Output' : outName(d);
  if (!quiet) toast('Playing on ' + outName(d));
  return true;
}
async function restoreOutput() {
  let want = ''; try { want = localStorage.getItem('output') || ''; } catch {}
  const list = await outputs();
  const hit = want && list.find((d) => outName(d) === want);
  if (hit) { if (audio.sinkId !== hit.deviceId) await setOutput(hit, true); }
  else if (audio.sinkId) { try { await audio.setSinkId(''); if (eqCtx && eqCtx.setSinkId) await eqCtx.setSinkId(''); } catch {} $('output').classList.remove('on'); $('output').title = 'Audio output'; }
}
async function openOutputMenu(anchor, above) {
  const list = await outputs(); const seen = new Set();
  const items = list.filter((d) => d.deviceId !== 'communications' && !seen.has(outName(d)) && seen.add(outName(d)));
  if (!items.some((d) => d.deviceId === 'default')) items.unshift({ deviceId: 'default', label: '' });
  const cur = audio.sinkId || 'default';
  const r = anchor.getBoundingClientRect();
  openMenu({ preventDefault() {}, clientX: r.right - 200, clientY: r.top - 12 - (items.length + 1) * 34 }, [{ label: 'Play on' }, ...items.map((d) => ({ label: (d.deviceId === cur ? '●  ' : '○  ') + outName(d), run: () => setOutput(d) }))]);
}
$('output').addEventListener('click', (e) => { e.stopPropagation(); openOutputMenu($('output')); });
if (navigator.mediaDevices) { navigator.mediaDevices.addEventListener('devicechange', restoreOutput); restoreOutput(); }

if ('mediaSession' in navigator) {
  navigator.mediaSession.setActionHandler('play', () => tryPlay()); navigator.mediaSession.setActionHandler('pause', () => audio.pause());
  navigator.mediaSession.setActionHandler('previoustrack', () => step(-1)); navigator.mediaSession.setActionHandler('nexttrack', () => step(1));
}
document.addEventListener('keydown', (e) => {
  const typing = ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName) && document.activeElement.type !== 'range';
  if (e.key === 'Escape') { if (!$('nowview').hidden && $('modal').hidden) closeNow(); closeModal(); $('menu').hidden = true; $('eq-panel').hidden = true; if (!$('connect').hidden) closeConnect(); return; }
  if (typing || !$('modal').hidden) return;
  if (e.code === 'Space') { e.preventDefault(); toggle(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && rows.length && renderRows) { e.preventDefault(); selection = new Set(rows.map((_, i) => i)); renderRows(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); $('search').focus(); }
  else if ((e.ctrlKey || e.metaKey) && e.key === ',') { e.preventDefault(); goRoot('settings'); }
  else if (e.key === 'Enter' && selection.size) { const ts = selected(); if (ts.length) playList(ts, 0); }
});

/* ---------- icons ---------- */
const ICONS = {
  device: ['M8.5 2h7A2.5 2.5 0 0 1 18 4.5v15a2.5 2.5 0 0 1-2.5 2.5h-7A2.5 2.5 0 0 1 6 19.5v-15A2.5 2.5 0 0 1 8.5 2z', 'M9.5 5.5h5v4h-5z', 'M12 13.2a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2z'],
  music: ['M9 18V5l11-2v13', 'M6.5 15.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z', 'M17.5 13.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z'],
  storage: ['M4 6.5C4 5 7.6 4 12 4s8 1 8 2.5S16.4 9 12 9 4 8 4 6.5z', 'M4 6.5v5.5c0 1.5 3.6 2.5 8 2.5s8-1 8-2.5V6.5', 'M4 12v5.5C4 19 7.6 20 12 20s8-1 8-2.5V12'],
  list: ['M4 6h11', 'M4 11h11', 'M4 16h7', 'M16 19v-7l4-1v7', 'M14.2 17.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6z'],
  mic: ['M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z', 'M6 11a6 6 0 0 0 12 0', 'M12 17v4', 'M9 21h6'],
  download: ['M12 4v11', 'M7.5 11 12 15.5 16.5 11', 'M5 20h14'],
  sync: ['M20 5v5h-5', 'M4 19v-5h5', 'M19.2 10A7.5 7.5 0 0 0 6 7.5L4 10', 'M4.8 14A7.5 7.5 0 0 0 18 16.5l2-2.5'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  clock: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M12 7.5V12l3 2'],
  image: ['M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z', 'M4 16l4.5-4.5L13 16l3-3 4 4', 'M15.5 7.5a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4z'],
  text: ['M5 6h14', 'M5 6v2', 'M19 6v2', 'M12 6v13', 'M9 19h6'],
  broom: ['M14 4l6 6', 'M12.5 5.5l6 6-3 3c-3 3-7.5 5-11.500 5 0-4 2-8.500 5-11.500z', 'M7 16l3 3'],
  book: ['M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z', 'M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3', 'M9 7.5h6'],
  plug: ['M9 3v5', 'M15 3v5', 'M6 8h12v3a6 6 0 0 1-12 0z', 'M12 17v4']
};
function icon(name, size = 18) {
  const NS = 'http://www.w3.org/2000/svg';
  const el = document.createElementNS(NS, 'svg'); el.setAttribute('viewBox', '0 0 24 24'); el.setAttribute('class', 'ic stroke'); el.style.width = el.style.height = size + 'px';
  for (const d of ICONS[name]) { const pth = document.createElementNS(NS, 'path'); pth.setAttribute('d', d); el.append(pth); }
  return el;
}

/* ---------- device sync ---------- */
let dev = null, planTimer = 0, lastPlan = null;
const mb = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e6 ? Math.round(n / 1e6) + ' MB' : n > 0 ? '< 1 MB' : '0 MB');
const hours = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.round(s / 60)} min`);
const ago = (ts) => { if (!ts) return 'Never'; const m = Math.round((Date.now() - ts) / 60000); return m < 1 ? 'Just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(ts).toLocaleDateString(); };
const albumKeyOf = (t) => albumArtist(t) + '\u0000' + albumName(t);
async function saveDev() { await api.devSave(dev.config); clearTimeout(planTimer); planTimer = setTimeout(refreshPlan, 250); }
/* a rename can change what is chosen for the player: take that over into the open page */
async function freshSelection() { if (!dev) return; const d = await api.devGet().catch(() => null); if (dev && d) Object.assign(dev.config.select, d.config.select); }
function setDot(on) { $('dev-dot').hidden = !on; }

function tile(ic, value, label, tone) { return h('div', { class: 'tile' + (tone ? ' ' + tone : '') }, h('div', { class: 'tile-ic' }, icon(ic, 18)), h('div', { class: 'tile-v' }, value), h('div', { class: 'tile-l' }, label)); }
async function refreshPlan() {
  const stats = document.getElementById('dev-stats'); if (!stats) return;
  const p = lastPlan = await api.devPlan();
  if (!document.getElementById('dev-stats')) return;
  const btn = document.getElementById('sync-btn'), pill = document.getElementById('dev-pill'), meter = document.getElementById('dev-meter'), legend = document.getElementById('dev-legend'), note = document.getElementById('dev-note');
  const connected = !p.error; setDot(connected);
  pill.className = 'pill ' + (connected ? 'ok' : 'off'); pill.textContent = connected ? 'Connected' : (p.error === 'No device folder selected' ? 'No device' : 'Not connected');
  btn.disabled = !connected && !syncJob; paintSyncChips();
  if (!connected) {
    meter.replaceChildren(); legend.textContent = 'Plug in the player. It is detected automatically.'; note.textContent = '';
    stats.replaceChildren(tile('music', '–', 'Tracks selected'), tile('storage', '–', 'Size on device'), tile('list', '–', 'Playlists'), tile('sync', '–', 'Pending changes'));
    return;
  }
  const used = Math.max(0, p.size - p.free), other = Math.max(0, used - p.syncedBytes), pct = (n) => (p.size ? Math.max(0, (n / p.size) * 100) : 0) + '%';
  const seg = (cls, n) => { const d = h('div', { class: 'seg ' + cls }); d.style.width = pct(n); return d; };
  meter.replaceChildren(seg('synced', p.syncedBytes), seg('other', other), seg('pending', Math.min(p.copyBytes, p.free)));
  const key = (cls, text) => h('span', { class: 'key' }, h('i', { class: cls }), text);
  legend.replaceChildren(...[key('synced', `Synced ${mb(p.syncedBytes)}`), key('other', `Other ${mb(other)}`), p.copyBytes ? key('pending', `Next sync ${mb(p.copyBytes)}`) : null, h('span', { class: 'key free' }, `${mb(p.free)} free of ${mb(p.size)}`)].filter(Boolean));
  const pending = p.copy + p.remove, tooBig = p.copyBytes > p.free;
  note.textContent = tooBig ? 'Not enough free space for this selection.' : `Last sync: ${ago(p.lastSync)}`; note.className = 'dev-note' + (tooBig ? ' warn' : '');
  btn.disabled = tooBig && !syncJob;
  stats.replaceChildren(
    tile('music', String(p.count), p.seconds ? `Tracks · ${hours(p.seconds)}` : 'Tracks selected'),
    tile('storage', mb(p.totalBytes), 'Size on device'),
    tile('list', String(p.playlists), p.playlists === 1 ? 'Playlist' : 'Playlists'),
    pending ? tile('sync', String(pending), `To sync · ${p.copy} new, ${p.remove} out`, 'hot') : tile('check', 'Up to date', `${num(p.onDevice, 'files')} on device`, 'ok'));
}
async function addToDevice(ts) {
  if (!dev) dev = await api.devGet();
  const keys = new Set(dev.config.select.albums); const shows = new Set(dev.config.select.shows);
  const books = new Set(dev.config.select.books || []);
  for (const t of ts) (t.kind === 'podcast' ? shows.add(showName(t)) : t.kind === 'audiobook' ? books.add(albumKeyOf(t)) : keys.add(albumKeyOf(t)));
  dev.config.select.albums = [...keys]; dev.config.select.shows = [...shows]; dev.config.select.books = [...books]; await api.devSave(dev.config);
  toast('Added to device sync. Open "Sync to device" to copy.');
}
function check(label, on, fn, sub, lead) {
  const i = h('input', { type: 'checkbox', class: 'box' }); i.checked = on; i.addEventListener('change', () => fn(i.checked));
  return h('label', { class: 'chk' }, i, lead || null, h('span', { class: 'chk-t' }, label), sub ? h('span', { class: 's' }, sub) : null);
}
function toggleRow(ic, title, sub, on, fn) {
  const i = h('input', { type: 'checkbox', class: 'switch' }); i.checked = on; i.addEventListener('change', () => fn(i.checked));
  return h('label', { class: 'opt' }, h('div', { class: 'opt-ic' }, icon(ic, 17)), h('div', { class: 'opt-t' }, h('div', {}, title), h('div', { class: 's' }, sub)), i);
}
const toggleIn = (arr, v, on) => { const s = new Set(arr); on ? s.add(v) : s.delete(v); return [...s]; };
const cardHead = (ic, title, count) => h('div', { class: 'card-h' }, icon(ic, 16), h('span', {}, title), count != null ? h('span', { class: 'count' }, String(count)) : null);
function thumb(t, letter) { const b = artBox(t, 96, letter); b.classList.add('thumb'); return b; }

async function vDevice(c) {
  setHead('Sync to device', '');
  if (!dev) { c.replaceChildren(); dev = await api.devGet(); if (view.name !== 'device') return; }
  const cfg = dev.config, sel = cfg.select, opt = cfg.options;
  if (!cfg.mount && dev.candidates.length) { cfg.mount = dev.candidates[0]; await api.devSave(cfg); dev = await api.devGet(); if (view.name !== 'device') return; }
  setHead('Sync to device', 'Choose what lives on your player');
  const root = h('div', { class: 'dev' });

  const name = h('button', { class: 'dev-name', title: 'Rename', onclick: () => ask('Device name', 'Only shown here.', dev.name, 'Save', async (v) => { cfg.name = v.trim() || null; await api.devSave(cfg); dev = null; render(); }) }, dev.name);
  root.append(h('section', { class: 'hero' },
    h('div', { class: 'hero-top' },
      h('div', { class: 'hero-ic' }, icon('device', 34)),
      h('div', { class: 'hero-id' }, h('div', { class: 'hero-row' }, name, h('span', { id: 'dev-pill', class: 'pill' }, '…')), h('div', { class: 's' }, cfg.mount || 'No device folder selected')),
      h('div', { class: 'hero-act' },
        h('button', { class: 'ghost', onclick: async () => { const p = await api.devChoose(); if (p) { cfg.mount = p; await api.devSave(cfg); dev = null; render(); } } }, 'Choose device'),
        h('button', { class: 'solid big', id: 'sync-btn', onclick: runSync }, icon('sync', 16), 'Sync now'))),
    h('div', { class: 'dev-live', id: 'dev-live', hidden: true }),
    h('div', { class: 'meter', id: 'dev-meter' }),
    h('div', { class: 'legend' }, h('div', { id: 'dev-legend', class: 'legend-keys' }), h('div', { id: 'dev-note', class: 'dev-note' }))));
  root.append(h('div', { class: 'tiles', id: 'dev-stats' }));

  const cols = h('div', { class: 'cols' });
  const left = h('div', { class: 'col' }), right = h('div', { class: 'col' });

  const artists = new Map();
  for (const a of groupAlbums(music())) { if (!artists.has(a.artist)) artists.set(a.artist, []); artists.get(a.artist).push(a); }
  const musicCard = h('section', { class: 'panel' }, cardHead('music', 'Music', `${num(music().length, 'tracks')}`));
  const musicBox = h('div', {});
  const allRow = toggleRow('music', 'All music', 'Everything in your library, including what you add later', sel.allMusic, (v) => { sel.allMusic = v; saveDev(); musicBox.hidden = v; });
  musicCard.append(allRow, musicBox); musicBox.hidden = sel.allMusic;
  if (!artists.size) musicBox.append(h('div', { class: 'none' }, 'No music in the library yet.'));
  for (const [artist, albums] of [...artists].sort((a, b) => cmp(a[0], b[0]))) {
    const boxes = [];
    const master = h('input', { type: 'checkbox', class: 'box' });
    const paint = () => { const n = albums.filter((a) => sel.albums.includes(a.key)).length; master.checked = n === albums.length; master.indeterminate = n > 0 && n < albums.length; };
    master.addEventListener('click', (e) => e.stopPropagation());
    master.addEventListener('change', () => { for (const a of albums) sel.albums = toggleIn(sel.albums, a.key, master.checked); boxes.forEach((b) => (b.checked = master.checked)); paint(); saveDev(); });
    const inner = h('div', { class: 'inner' });
    for (const a of albums.sort((x, y) => cmp(x.album, y.album))) {
      const row = check(a.album, sel.albums.includes(a.key), (v) => { sel.albums = toggleIn(sel.albums, a.key, v); paint(); saveDev(); }, `${num(a.tracks.length, 'tracks')} · ${mb(a.tracks.reduce((n, t) => n + t.size, 0))}`, thumb(a.cover, a.album));
      boxes.push(row.querySelector('input')); inner.append(row);
    }
    paint();
    const nTracks = albums.reduce((n, a) => n + a.tracks.length, 0);
    const sum = h('summary', {}, master, thumb(albums.find((a) => a.cover.hasArt)?.cover || albums[0].cover, artist), h('span', { class: 'chk-t' }, artist), h('span', { class: 's' }, `${albums.length} ${albums.length === 1 ? 'album' : 'albums'} · ${num(nTracks, 'tracks')}`), h('span', { class: 'tw' }, '›'));
    musicBox.append(h('details', {}, sum, inner));
  }
  left.append(musicCard);

  const plCard = h('section', { class: 'panel' }, cardHead('list', 'Playlists', lib.playlists.length));
  if (!lib.playlists.length) plCard.append(h('div', { class: 'none' }, 'No playlists yet. Create one with the + in the sidebar.'));
  for (const p of lib.playlists) plCard.append(check(p.name, sel.playlists.includes(p.file), (v) => { sel.playlists = toggleIn(sel.playlists, p.file, v); saveDev(); }, `${num(p.items.length, 'tracks')}`));
  const shows = new Map(); for (const t of podcasts()) { if (!shows.has(showName(t))) shows.set(showName(t), []); shows.get(showName(t)).push(t); }
  const podCard = h('section', { class: 'panel' }, cardHead('mic', 'Podcasts', shows.size));
  if (!shows.size) podCard.append(h('div', { class: 'none' }, 'No podcasts in the library.'));
  for (const [show, ts] of [...shows].sort((a, b) => cmp(a[0], b[0]))) podCard.append(check(show, sel.shows.includes(show), (v) => { sel.shows = toggleIn(sel.shows, show, v); saveDev(); }, `${num(ts.length, 'episodes')}`, thumb(ts.find((t) => t.hasArt) || ts[0], show)));

  sel.books = sel.books || [];
  const bookList = groupAlbums(audiobooks()).sort((a, b) => cmp(a.album, b.album));
  const bookCard = h('section', { class: 'panel' }, cardHead('book', 'Audiobooks', bookList.length));
  if (!bookList.length) bookCard.append(h('div', { class: 'none' }, 'No audiobooks in the library.'));
  for (const a of bookList) bookCard.append(check(a.album, sel.books.includes(a.key), (v) => { sel.books = toggleIn(sel.books, a.key, v); saveDev(); }, `${num(a.tracks.length, 'chapters')} · ${mb(a.tracks.reduce((n, t) => n + t.size, 0))}`, thumb(a.cover, a.album)));

  const encSel = dropdown([['latin1', 'Western'], ['utf8', 'UTF-8'], ['utf8bom', 'UTF-8 with BOM'], ['utf16le', 'UTF-16']], opt.playlistEncoding, (v) => { opt.playlistEncoding = v; saveDev(); });
  const optCard = h('section', { class: 'panel' }, cardHead('device', 'Options'),
    toggleRow('image', 'Remove covers on the device', 'Saves space. Your library keeps them.', opt.stripArt, (v) => { opt.stripArt = v; saveDev(); }),
    toggleRow('mic', 'Only unplayed episodes', 'Played ones leave the device on the next sync.', opt.unplayedOnly, (v) => { opt.unplayedOnly = v; saveDev(); }),
    h('div', { class: 'opt' }, h('div', { class: 'opt-ic' }, icon('text', 17)), h('div', { class: 'opt-t' }, h('div', {}, 'Playlist text format'), h('div', { class: 's' }, 'Change only if playlists with umlauts show "no files".')), encSel),
    h('button', { class: 'opt act', onclick: cleanMac }, h('div', { class: 'opt-ic' }, icon('broom', 17)), h('div', { class: 'opt-t' }, h('div', {}, 'Remove Mac leftovers'), h('div', { class: 's' }, 'Hidden files a Mac leaves on the device.')), h('span', { class: 'tw' }, '›')));
  right.append(plCard, podCard, bookCard, optCard);
  cols.append(left, right); root.append(cols);
  c.replaceChildren(root); refreshPlan();
}
async function cleanMac() {
  const list = await api.devMacJunk();
  if (!list.length) return toast('No Mac leftovers found');
  ask(`Remove ${list.length} Mac leftover item(s)?`, `Hidden files a Mac leaves behind (${list.slice(0, 3).join(', ')}${list.length > 3 ? ', …' : ''}). No music is touched.`, null, 'Remove', async () => { toast(`Removed ${await api.devCleanMac()} item(s)`); refreshPlan(); });
}
/* full-screen sync: current cover travels to the device, ring shows overall progress */
function svgEl(tag, attrs) { const el = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; }
const clock = (ms) => { const s2 = Math.max(0, Math.round(ms / 1000)); return s2 >= 3600 ? `${Math.floor(s2 / 3600)} h ${Math.round((s2 % 3600) / 60)} min` : s2 >= 60 ? `${Math.floor(s2 / 60)} min ${s2 % 60} s` : `${s2} s`; };
let syncJob = null;   // { running, finished, frac, label }
function showSync() { const v = $('syncview'); v.hidden = false; requestAnimationFrame(() => v.classList.add('show')); if (syncJob) syncJob.min = false; paintSyncChips(); }
function hideSync() { const v = $('syncview'); v.classList.remove('show'); setTimeout(() => { if (!syncJob || syncJob.min) v.hidden = true; }, 240); if (syncJob) syncJob.min = true; paintSyncChips(); }
const chipEl = { built: false };
function paintSyncChips() {
  const chip = $('sync-chip'), btn = document.getElementById('sync-btn'), live = document.getElementById('dev-live');
  const done = !!(syncJob && syncJob.finished), pc = syncJob ? (done ? 100 : Math.floor(syncJob.frac * 100)) : 0;
  const title = done ? syncJob.word || 'Sync finished' : `Syncing ${pc}%`, sub = done ? 'Open the summary' : (syncJob && syncJob.label) || '';
  if (!chipEl.built) {
    chipEl.built = true;
    chipEl.spin = h('span', { class: 'chip-ic spin' }, icon('sync', 14)); chipEl.ok = h('span', { class: 'chip-ic ok' }, icon('check', 14));
    chipEl.title = h('span', {}, ''); chipEl.sub = h('div', { class: 'chip-sub' }, ''); chipEl.fill = h('div', {});
    chipEl.show = h('button', { class: 'chip-go', onclick: (e) => { e.stopPropagation(); showSync(); } }, 'Show');
    chip.replaceChildren(h('div', { class: 'chip-top' }, chipEl.spin, chipEl.ok, chipEl.title, chipEl.show), chipEl.sub, h('div', { class: 'chip-bar' }, chipEl.fill));
  }
  // while a sync runs, this chip takes the place of the "Sync to device" entry
  if (syncJob && chip.hidden) setTimeout(() => chip.scrollIntoView({ block: 'nearest' }));
  chip.hidden = !syncJob; $('nav-device').hidden = !!syncJob;
  if (syncJob) {
    chipEl.title.textContent = title; chipEl.sub.textContent = sub; chipEl.fill.style.width = pc + '%';
    chip.classList.toggle('done', done); chip.classList.toggle('active', view.name === 'device' && !backStack.length);
  }
  if (btn && btn.dataset.state !== (syncJob ? title : 'idle')) { btn.dataset.state = syncJob ? title : 'idle'; btn.replaceChildren(icon('sync', 16), syncJob ? (done ? 'Show summary' : title) : 'Sync now'); }
  if (live) {
    live.hidden = !syncJob;
    if (syncJob) {
      if (!live.firstChild) live.replaceChildren(h('div', { class: 'live-t' }, h('span', { class: 'live-dot' }), h('span', { class: 'live-title' }, ''), h('span', { class: 's' }, '')), h('div', { class: 'bar' }, h('div', {})), h('button', { class: 'ghost', onclick: showSync }, 'Show'));
      live.querySelector('.live-dot').classList.toggle('done', done); live.querySelector('.live-title').textContent = title; live.querySelector('.live-t .s').textContent = done ? '' : sub;
      live.querySelector('.bar div').style.width = pc + '%'; live.querySelector('button').textContent = done ? 'Show summary' : 'Show';
    }
  }
}
$('sync-chip').addEventListener('click', () => goRoot('device'));
$('sync-chip').addEventListener('keydown', (e) => { if (e.key === 'Enter') goRoot('device'); });
async function runSync() {
  if (syncJob) return showSync();
  syncJob = { running: true, finished: false, frac: 0, label: 'Getting ready', min: false };
  const view2 = $('syncview'), R = 66, C = 2 * Math.PI * R;
  const bg = h('div', { class: 'sv-bg' });
  const cover = h('div', { class: 'sv-cover' }, icon('music', 44));
  const ring = svgEl('svg', { viewBox: '0 0 150 150', class: 'sv-ring' });
  const arc = svgEl('circle', { cx: 75, cy: 75, r: R, class: 'arc', 'stroke-dasharray': C, 'stroke-dashoffset': C, transform: 'rotate(-90 75 75)' });
  ring.append(svgEl('circle', { cx: 75, cy: 75, r: R, class: 'track' }), arc);
  const pct = h('div', { class: 'sv-pct' }, '0%');
  const devBox = h('div', { class: 'sv-dev' }, ring, h('div', { class: 'sv-dev-ic' }, icon('device', 40)), pct);
  const lane = h('div', { class: 'sv-lane' }, h('i', {}), h('i', {}), h('i', {}), h('i', {}), h('i', {}));
  const stage = h('div', { class: 'sv-stage' }, cover, lane, devBox);
  const kicker = h('div', { class: 'sv-kick' }, `Syncing to ${(dev && dev.name) || 'device'}`);
  const title = h('div', { class: 'sv-title' }, 'Getting ready…'), subl = h('div', { class: 'sv-sub' }, '');
  const fileFill = h('div', {}), fileBar = h('div', { class: 'sv-filebar' }, fileFill), fileTxt = h('div', { class: 'sv-filetxt' }, '');
  const stat = (label) => { const v = h('div', { class: 'sv-v' }, '–'); return { el: h('div', { class: 'sv-stat' }, v, h('div', { class: 'sv-l' }, label)), v }; };
  const sFiles = stat('Files'), sData = stat('Copied'), sSpeed = stat('Speed'), sLeft = stat('Time left');
  const recent = h('div', { class: 'sv-recent' });
  const cancelBtn = h('button', { class: 'ghost big', onclick: () => { api.devCancel(); cancelBtn.disabled = true; cancelBtn.textContent = 'Stopping after this file…'; } }, 'Cancel');
  const hideBtn = h('button', { class: 'sv-hide', title: 'Keep syncing in the background', onclick: hideSync }, icon('minimize', 16), 'Hide');
  const wrap = h('div', { class: 'sv-wrap' }, kicker, stage, h('div', { class: 'sv-now' }, title, subl, fileBar, fileTxt),
    h('div', { class: 'sv-stats' }, sFiles.el, sData.el, sSpeed.el, sLeft.el), recent, h('div', { class: 'sv-actions' }, cancelBtn));
  view2.replaceChildren(bg, hideBtn, wrap); showSync();

  let curSrc = null; const samples = [];
  const setCover = (t) => {
    const url = t ? artUrl(t, 600) : null;
    const img = url ? h('img', { alt: '', src: url }) : null;
    const next = h('div', { class: 'sv-cover in' }, icon(t && t.kind === 'audiobook' ? 'book' : t && t.kind === 'podcast' ? 'mic' : 'music', 44), img);
    if (img) { img.addEventListener('load', () => { img.classList.add('ready'); bg.style.backgroundImage = `url("${url}")`; bg.classList.add('on'); }); img.addEventListener('error', () => { img.remove(); bg.classList.remove('on'); }); } else bg.classList.remove('on');
    const old = stage.querySelector('.sv-cover'); old.classList.add('fly'); old.classList.remove('in');
    stage.insertBefore(next, old); setTimeout(() => old.remove(), 620);
  };
  syncProgress = (p) => {
    const frac = p.bytesTotal ? Math.min(1, p.bytesDone / p.bytesTotal) : (p.total ? p.done / p.total : 1);
    arc.setAttribute('stroke-dashoffset', C * (1 - frac)); pct.textContent = Math.floor(frac * 100) + '%';
    syncJob.frac = frac; if (p.name) syncJob.label = (byPath.get(p.src) || {}).title || p.name; paintSyncChips();
    if (p.phase === 'remove') { title.textContent = 'Removing ' + p.name; subl.textContent = 'Making room'; fileTxt.textContent = ''; return; }
    if (p.phase !== 'copy' && p.phase !== 'copied') return;
    const t = byPath.get(p.src);
    if (p.src !== curSrc) {
      curSrc = p.src; setCover(t);
      title.textContent = t ? t.title : p.name;
      subl.textContent = t ? [t.kind === 'podcast' ? showName(t) : albumArtist(t), t.kind === 'podcast' ? '' : t.album].filter(Boolean).join(' · ') : '';
    }
    fileFill.style.width = (p.frac || 0) * 100 + '%';
    fileTxt.textContent = p.prep ? 'Reading from your library…' : `${mb((p.frac || 0) * p.fileBytes)} of ${mb(p.fileBytes)}`;
    sFiles.v.textContent = `${p.fileNo} / ${p.files}`; sData.v.textContent = `${mb(p.bytesDone)} / ${mb(p.bytesTotal)}`;
    const now = Date.now(); samples.push([now, p.bytesDone]); while (samples.length > 2 && now - samples[0][0] > 4000) samples.shift();
    const dt = (now - samples[0][0]) / 1000, speed = dt > 0.4 ? (p.bytesDone - samples[0][1]) / dt : 0;
    if (speed > 0) { sSpeed.v.textContent = (speed / 1e6).toFixed(speed < 1e7 ? 1 : 0) + ' MB/s'; sLeft.v.textContent = clock(((p.bytesTotal - p.bytesDone) / speed) * 1000); }
    if (p.phase === 'copied') {
      const row = h('div', { class: 'sv-row' }, t ? thumb(t, t.title) : null, h('span', { class: 'sv-rt' }, t ? t.title : p.name), h('span', { class: 'sv-ok' }, icon('check', 14)));
      recent.prepend(row); while (recent.children.length > 3) recent.lastChild.remove();
    }
  };

  let r = null, err = null;
  try { r = await api.devSync(); } catch (e) { err = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
  syncProgress = null;
  syncJob.running = false; syncJob.finished = true; syncJob.frac = 1;
  syncJob.word = err ? 'Sync failed' : r.cancelled ? 'Sync stopped' : 'Sync finished';
  if (syncJob.min) toast(syncJob.word);
  const close = () => { syncJob = null; view2.classList.remove('show'); setTimeout(() => { if (syncJob) return; view2.hidden = true; view2.replaceChildren(); }, 240); paintSyncChips(); refreshPlan(); };
  const ok = r && !r.cancelled && !r.failed.length;
  const big = h('div', { class: 'sv-done ' + (ok ? 'ok' : 'warn') }, icon(ok ? 'check' : 'sync', 54));
  const tiles = r ? h('div', { class: 'sv-stats' },
    h('div', { class: 'sv-stat' }, h('div', { class: 'sv-v' }, String(r.copied)), h('div', { class: 'sv-l' }, 'Copied')),
    h('div', { class: 'sv-stat' }, h('div', { class: 'sv-v' }, mb(r.bytes || 0)), h('div', { class: 'sv-l' }, 'Data')),
    h('div', { class: 'sv-stat' }, h('div', { class: 'sv-v' }, String(r.removed)), h('div', { class: 'sv-l' }, 'Removed')),
    h('div', { class: 'sv-stat' }, h('div', { class: 'sv-v' }, clock(r.ms || 0)), h('div', { class: 'sv-l' }, 'Duration'))) : null;
  wrap.replaceChildren(
    h('div', { class: 'sv-kick' }, (dev && dev.name) || 'Device'), big,
    h('div', { class: 'sv-now' }, h('div', { class: 'sv-title' }, err ? 'Sync failed' : r.cancelled ? 'Sync stopped' : r.failed.length ? 'Synced with problems' : 'All synced'),
      h('div', { class: 'sv-sub' }, err || (r.failed.length ? `${r.failed.length} file(s) failed: ${r.failed[0]}` : r.cancelled ? 'Everything copied so far is safe. Sync again to continue.' : `${r.playlists} playlists written. Eject the player before unplugging it.`))),
    ...(tiles ? [tiles] : []), h('div', { class: 'sv-actions' }, h('button', { class: 'solid big', onclick: close }, 'Done')));
  wrap.classList.add('finished'); hideBtn.remove(); paintSyncChips(); refreshPlan();
}
let syncProgress = null;
api.onDevProgress((p) => syncProgress && syncProgress(p));

/* device plugged in: full-screen moment */
let connectTimer = 0;
function closeConnect() { const o = $('connect'); o.classList.remove('show'); clearTimeout(connectTimer); connectTimer = setTimeout(() => (o.hidden = true), 220); }
api.onDevConnected((d) => {
  dev = null; setDot(true);
  if (!prefs.notify) { toast(`${d.name} connected`); if (view.name === 'device') render(); return; }
  const o = $('connect');
  o.replaceChildren(h('div', { class: 'connect-box' },
    h('div', { class: 'connect-ic' }, h('span', { class: 'ring' }), h('span', { class: 'ring r2' }), icon('device', 64)),
    h('div', { class: 'connect-k' }, 'Device connected'),
    h('div', { class: 'connect-n' }, d.name),
    h('div', { class: 'connect-s' }, `${d.label} · ${mb(d.free)} free of ${mb(d.size)}`),
    h('div', { class: 'connect-a' }, h('button', { class: 'solid big', onclick: () => { closeConnect(); goRoot('device'); } }, icon('sync', 16), 'Open sync'), h('button', { class: 'ghost big', onclick: closeConnect }, 'Later'))));
  clearTimeout(connectTimer); o.hidden = false; requestAnimationFrame(() => o.classList.add('show'));
  if (view.name === 'device') render();
});
api.onDevDisconnected(() => { setDot(false); closeConnect(); toast('Device disconnected'); if (view.name === 'device') { dev = null; render(); } });
$('connect').addEventListener('mousedown', (e) => { if (e.target === $('connect')) closeConnect(); });
api.devGet().then((d) => setDot(d.connected)).catch(() => {});

/* ---------- fix-ups: one card per thing that is missing ---------- */
let todos = null, todoFilter = 'all', todoKeys = null;
const TODO_TYPES = { cover: ['image', 'Covers'], artistpic: ['user', 'Artist pictures'], name: ['text', 'Names'], clean: ['sparkle', 'Odd names'], numbers: ['list', 'Track numbers'], year: ['clock', 'Year'], genre: ['music', 'Genre'] };
ICONS.sparkle = ['M11 3l1.900 5.100L18 10l-5.100 1.900L11 17l-1.900-5.100L4 10l5.100-1.900z', 'M18.500 15l.8 2.200 2.200.8-2.200.8-.8 2.200-.8-2.200-2.200-.8 2.200-.8z'];
ICONS.minimize = ['M5 12h14', 'M8 17l4 3 4-3'];
ICONS.down = ['M6 9l6 6 6-6'];
ICONS.user = ['M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8z', 'M4.500 20a7.500 7.500 0 0 1 15 0'];
ICONS.upload = ['M12 16V5', 'M7.500 9.500 12 5l4.500 4.500', 'M5 19h14'];
const dirOf = (t) => t.path.split('/').slice(0, -1).join('/');
const folderName = (t, up = 1) => { const parts = t.path.split('/'); return parts[parts.length - 1 - up] || ''; };
function applyResults(res) {
  for (const r of res) if (r.ok) { const i = lib.tracks.findIndex((t) => t.path === r.path); if (i >= 0) lib.tracks[i] = r.track; byPath.set(r.path, r.track); }
  queue = queue.map((t) => byPath.get(t.path) || t); showNow(); freshSelection();
  const bad = res.filter((r) => !r.ok); if (bad.length) toast(`${bad.length} file(s) could not be written: ${bad[0].error}`);
  return !bad.length;
}
/* odd names: underscores, dots as spaces, file endings, track numbers, "Artist - Title", video and website leftovers */
function cleanText(s) {
  let v = String(s || '').replace(/%20/g, ' ').replace(/\.(mp3|flac|m4a|m4b|wav|ogg|wma)$/i, '').replace(/_/g, ' ');
  const parts = v.split('.');
  if (!/\s/.test(v) && parts.length >= 3 && !parts.every((x) => x.length <= 1)) v = parts.join(' ');
  v = v.replace(/\s*[\[(]\s*(official\s+)?(music\s+|lyrics?\s+)?(video|audio|visuali[sz]er|lyrics?|hd|hq|4k)\s*[\])]/gi, '')
    .replace(/\s*[\[(][^\])]*(www\.|\.com|\.net|\.org|kbps)[^\])]*[\])]/gi, '')
    .replace(/\s*-?\s*(www\.)?[a-z0-9-]+\.(com|net|org|ru|to|cc|info)\b/gi, '')
    .replace(/\s+-\s+YouTube$/i, '');
  return v.replace(/\s{2,}/g, ' ').replace(/^[\s\-–.]+|[\s\-–]+$/g, '').trim();
}
function cleanTitle(t) {
  let v = cleanText(t.title), artist = null, track = null;
  const num = /^(\d{1,3})\s*[-.)]\s+(.+)$/.exec(v) || /^(\d{1,3})\s+-\s*(.+)$/.exec(v) || /^(\d{2})\s+(\D.*)$/.exec(v);
  const plain = num && !/^\d+\s*[-.)]/.test(v);   // "12 Title" with no separator: only trust it when zero-padded or confirmed by the tag
  if (num && +num[1] > 0 && +num[1] < 200 && (!t.track || t.track === +num[1]) && (!plain || num[1][0] === '0' || t.track === +num[1])) { v = num[2].trim(); if (!t.track) track = +num[1]; }
  const dash = /^(.+?)\s+[-–]\s+(.+)$/.exec(v);
  if (dash) {
    const left = dash[1].trim().toLowerCase();
    if ([t.artist, t.albumArtist].some((a) => a && (a.toLowerCase() === left || cleanText(a).toLowerCase() === left))) v = dash[2].trim();
    else if (!t.artist && !t.albumArtist) { artist = dash[1].trim(); v = dash[2].trim(); }
  }
  return { title: v || t.title, artist, track };
}
function oddNameCards(named) {
  const out = [];
  const artists = new Map();   // one card per artist spelling, covering artist and album artist tags
  for (const t of named) for (const field of ['artist', 'albumArtist']) { const v = t[field]; if (!v) continue; if (!artists.has(v)) artists.set(v, { artist: [], albumArtist: [], t }); artists.get(v)[field].push(t.path); }
  for (const [old, g] of artists) { const neu = cleanText(old); if (!neu || neu === old) continue; const n = new Set([...g.artist, ...g.albumArtist]).size;
    out.push({ id: 'clean|artist|' + old, type: 'clean', title: 'Odd artist name', subject: old, neu, sub: `${n} ${n === 1 ? 'track' : 'tracks'}`, cover: g.t, tracks: [], writes: [{ paths: g.artist, field: 'artist' }, { paths: g.albumArtist, field: 'albumArtist' }] }); }
  const albums = new Map();
  for (const t of named) { if (!t.album) continue; if (!albums.has(t.album)) albums.set(t.album, { paths: [], t }); albums.get(t.album).paths.push(t.path); }
  for (const [old, g] of albums) { const neu = cleanText(old); if (!neu || neu === old) continue;
    out.push({ id: 'clean|album|' + old, type: 'clean', title: 'Odd album name', subject: old, neu, sub: `${albumArtist(g.t)} · ${g.paths.length} ${g.paths.length === 1 ? 'track' : 'tracks'}`, cover: g.t, tracks: [], writes: [{ paths: g.paths, field: 'album' }] }); }
  for (const t of named) { const c = cleanTitle(t); if (c.title === t.title && !c.artist && !c.track) continue;
    out.push({ id: 'clean|title|' + t.path, type: 'clean', title: 'Odd title', subject: t.title, neu: c.title, sub: [albumArtist(t), t.album].filter(Boolean).join(' · '), cover: t, tracks: [], setArtist: c.artist, setTrack: c.track, writes: [{ paths: [t.path], field: 'title' }] }); }
  return out;
}
/* Fix-up saves run in the background, one after the other, so the next card is there at once
   even when a save takes a minute on a network drive. */
const pendingFix = new Set(); let fixChain = Promise.resolve(), todoStale = false;
function paintFixPending() {
  const el = document.getElementById('fix-pending'); if (!el) return;
  el.hidden = !pendingFix.size;
  el.replaceChildren(icon('sync', 13), `Saving ${pendingFix.size} ${pendingFix.size === 1 ? 'change' : 'changes'} in the background`);
}
function queueFix(item, job) {
  pendingFix.add(item.id); paintFixPending();
  fixChain = fixChain.then(async () => {
    let ok = false, msg = '';
    try { ok = await job(); } catch (e) { msg = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
    pendingFix.delete(item.id); todoStale = true;
    if (!ok) {
      const day = new Date().toLocaleDateString('sv');
      if (lib.todo.fixed && lib.todo.fixed[day]) { lib.todo.fixed[day]--; lib.todo.total = Math.max(0, (lib.todo.total || 1) - 1); api.saveTodo(lib.todo); }
      toast(`Could not save "${item.subject}"${msg ? ': ' + msg : ''}. The card is back in the stack.`);
    }
    paintFixPending();
    if (view.name !== 'todo') { todos = null; todoStale = false; paintTodoCount(); if ($('modal').hidden) render(); }
    else if (!pendingFix.size && (!todos || !todos.length)) { todos = null; todoStale = false; render(); }
  });
}
function buildTodos() {
  const out = [], gone = new Set(lib.todo.dismissed);
  const add = (o) => { if (prefs.fix[o.type] !== false && !gone.has(o.id) && !pendingFix.has(o.id)) out.push(o); };
  const hasCover = (ts) => ts.some((t) => t.hasArt || lib.coverDirs.has(dirOf(t)));
  const named = lib.tracks.filter((t) => t.kind !== 'podcast');
  // names first: tracks without an album are grouped by folder
  const noAlbum = new Map();
  const kindFolders = [lib.podcastFolder, lib.audiobookFolder, 'music', 'audio', 'mp3'].filter(Boolean).map((x) => x.toLowerCase());
  const hint = (x) => (x && !kindFolders.includes(x.toLowerCase()) ? x : '');   // "Audiobooks" or "Music" is a shelf, never an album or artist
  for (const t of named.filter((x) => !x.album && x.kind !== 'audiobook')) { const d = dirOf(t); if (!noAlbum.has(d)) noAlbum.set(d, []); noAlbum.get(d).push(t); }
  for (const [d, ts] of noAlbum) {
    const needArtist = ts.every((t) => !t.artist && !t.albumArtist);
    add({ id: 'name|' + d, type: 'name', title: needArtist ? 'Missing album and artist' : 'Missing album name', subject: d.split('/').pop() || 'Top folder', sub: `${ts.length} ${ts.length === 1 ? 'file' : 'files'} in ${d || 'the library folder'}`, tracks: ts,
      fields: [['album', 'Album', hint(folderName(ts[0], 1))], ...(needArtist ? [['artist', 'Artist', hint(folderName(ts[0], 2))]] : [])] });
  }
  // audiobooks: one card per book, already filled in with what the folder or file name suggests
  for (const a of groupAlbums(audiobooks().filter((t) => !t.album))) {
    const ts = a.tracks, needAuthor = ts.every((t) => !t.artist && !t.albumArtist), guess = ts[0].author || '';
    add({ id: 'name|book|' + a.key, type: 'name', title: needAuthor ? 'Book title and author are not in the file' : 'Book title is not in the file', subject: a.album,
      sub: ts.length === 1 ? ts[0].path : `${num(ts.length, 'chapters')} in ${dirOf(ts[0])}`, tracks: ts, cover: a.cover,
      fields: [['album', 'Book', '', a.album], ...(needAuthor ? [['artist', 'Author', '', guess, true]] : [])] });
  }
  const albums = groupAlbums(named.filter((t) => t.album));
  for (const a of albums) {
    const ts = a.tracks, music1 = ts[0].kind === 'music';
    if (ts.every((t) => !t.artist && !t.albumArtist)) add({ id: 'artist|' + a.key, type: 'name', title: 'Missing artist', subject: a.album, sub: `${num(ts.length, 'tracks')}`, tracks: ts, cover: a.cover, fields: [music1 ? ['artist', 'Artist', hint(folderName(ts[0], 2))] : ['artist', 'Author', '', ts[0].author || '']] });
    if (!hasCover(ts)) add({ id: 'cover|' + a.key, type: 'cover', title: 'Missing cover', subject: a.album, sub: `${a.artist} · ${num(ts.length, music1 ? 'tracks' : 'chapters')}`, tracks: ts, query: `${a.artist} ${a.album} ${music1 ? 'album cover' : 'audiobook cover'}` });
    if (ts.length > 1 && ts.every((t) => !t.track)) add({ id: 'numbers|' + a.key, type: 'numbers', title: 'Missing track numbers', subject: a.album, sub: `${a.artist} · ${num(ts.length, 'tracks')}`, tracks: [...ts].sort((x, y) => cmp(x.path, y.path)), cover: a.cover });
    if (music1 && ts.every((t) => !t.year)) add({ id: 'year|' + a.key, type: 'year', title: 'Missing year', subject: a.album, sub: a.artist, tracks: ts, cover: a.cover, fields: [['year', 'Year', '']] });
    if (music1 && ts.every((t) => !t.genre)) add({ id: 'genre|' + a.key, type: 'genre', title: 'Missing genre', subject: a.album, sub: a.artist, tracks: ts, cover: a.cover, fields: [['genre', 'Genre', '']] });
  }
  for (const card of oddNameCards(named)) add(card);
  const shows = new Map(); for (const t of podcasts()) { if (!shows.has(showName(t))) shows.set(showName(t), []); shows.get(showName(t)).push(t); }
  for (const [name, ts] of shows) if (!hasCover(ts)) add({ id: 'cover|show|' + name, type: 'cover', title: 'Missing cover', subject: name, sub: `Podcast · ${num(ts.length, 'episodes')}`, tracks: ts, query: `${name} podcast cover` });
  const artists = new Map(); for (const t of music()) { const n = t.albumArtist || t.artist; if (!n) continue; if (!artists.has(n)) artists.set(n, []); artists.get(n).push(t); }
  for (const [name, ts] of artists) if (!lib.artistImages[artistKey(name)]) add({ id: 'artistpic|' + artistKey(name), type: 'artistpic', title: 'Missing artist picture', subject: name, sub: `${num(new Set(ts.map(albumName)).size, 'albums')} · ${num(ts.length, 'tracks')}`, tracks: ts, artist: name, query: `${name} musician` });
  const order = Object.keys(TODO_TYPES);
  return out.sort((x, y) => order.indexOf(x.type) - order.indexOf(y.type) || cmp(x.subject, y.subject));
}
function paintTodoCount() { const n = lib.root ? (todos || buildTodos()).length : 0; const b = $('todo-count'); b.hidden = !n; b.textContent = n > 99 ? '99+' : String(n); }

async function toJpeg(blob) {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, (lib.coverMax || 1000) / Math.max(bmp.width, bmp.height));
  const cv = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
  const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height); cx.drawImage(bmp, 0, 0, cv.width, cv.height);
  const out = await cv.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
  return { bytes: new Uint8Array(await out.arrayBuffer()), url: URL.createObjectURL(out), w: bmp.width, h: bmp.height };
}
const firstUrl = (text) => { const m = /https?:\/\/[^\s"'<>]+/.exec(text || ''); return m ? m[0] : null; };
async function imageFromTransfer(dt) {
  const file = [...(dt.files || [])].find((f) => f.type.startsWith('image/')) || [...(dt.items || [])].filter((i) => i.kind === 'file' && i.type.startsWith('image/')).map((i) => i.getAsFile())[0];
  if (file) return toJpeg(file);
  const html = dt.getData('text/html'); const src = html && /<img[^>]+src=["']([^"']+)["']/i.exec(html);
  const url = (src && firstUrl(src[1])) || firstUrl(dt.getData('text/uri-list')) || firstUrl(dt.getData('text/plain'));
  if (!url) throw new Error('No image found in that');
  return toJpeg(new Blob([await api.fetchImage(url)]));
}

async function shrinkCovers() {
  const text = h('p', {}, 'Checking covers…'), fill = h('div', {});
  const clean = (e) => String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  coversProgress = (p) => { text.textContent = `${p.apply ? 'Shrinking' : 'Checking'} covers (${p.done} of ${p.total})`; fill.style.width = (p.done / p.total) * 100 + '%'; };
  modal(h('h2', {}, 'Shrink large covers'), text, h('div', { class: 'bar' }, fill));
  let r; try { r = await api.coversScan(); } catch (e) { coversProgress = null; closeModal(); return toast(clean(e)); }
  if (!r.files) { coversProgress = null; return modal(h('h2', {}, 'Covers are fine'), h('p', {}, `Checked ${num(r.checked, 'files')}. No cover is larger than ${lib.coverMax} px or 350 KB.`), h('div', { class: 'modal-actions' }, h('button', { class: 'solid', onclick: closeModal }, 'OK'))); }
  modal(h('h2', {}, `${num(r.files, 'files')} have oversized covers`), h('p', {}, `Shrinking them to ${lib.coverMax} px JPEG frees about ${mb(r.saved)}. The covers inside the files are replaced. This cannot be undone.`),
    h('div', { class: 'modal-actions' }, h('button', { class: 'ghost', onclick: () => { coversProgress = null; closeModal(); } }, 'Cancel'), h('button', { class: 'solid', onclick: async () => {
      fill.style.width = '0'; modal(h('h2', {}, 'Shrinking covers'), text, h('div', { class: 'bar' }, fill));
      let d; try { d = await api.coversShrink(); } catch (e) { coversProgress = null; closeModal(); return toast(clean(e)); }
      coversProgress = null; setLib(await api.get());
      modal(h('h2', {}, 'Done'), h('p', {}, `${num(d.files, 'files')} updated, ${mb(d.saved)} freed.${d.failed ? ` ${d.failed} could not be changed.` : ''}`), h('div', { class: 'modal-actions' }, h('button', { class: 'solid', onclick: closeModal }, 'OK')));
    } }, 'Shrink')));
}
let coversProgress = null;
api.onCoversProgress((p) => coversProgress && coversProgress(p));

function vTodo(c) {
  if (!todos) todos = buildTodos();
  paintTodoCount();
  const counts = {}; for (const t of todos) counts[t.type] = (counts[t.type] || 0) + 1;
  if (todoFilter !== 'all' && !counts[todoFilter]) todoFilter = 'all';
  const list = todos.filter((t) => todoFilter === 'all' || t.type === todoFilter);
  const fixedToday = (lib.todo.fixed || {})[new Date().toLocaleDateString('sv')] || 0;
  setHead('Fix-ups', todos.length ? `${todos.length} open · ${fixedToday ? fixedToday + ' fixed today' : 'one card at a time'}${lib.todo.total ? ' · ' + lib.todo.total + ' in total' : ''}` : 'Nothing to fix', [h('button', { class: 'ghost', onclick: shrinkCovers }, 'Shrink large covers')]);
  todoKeys = null;
  if (!todos.length) { c.replaceChildren(h('div', { class: 'todo-done' }, h('div', { class: 'done-ic' }, icon('check', 40)), lookouts(), h('h2', {}, pendingFix.size ? 'Nothing left to decide' : 'All tidy'), h('p', {}, pendingFix.size ? 'Your last changes are still being written.' : 'Every album has a cover, every artist a picture, and no names are missing.'), h('div', { id: 'fix-pending', class: 'fix-pending', hidden: true }))); paintFixPending(); return; }
  const chips = h('div', { class: 'chips' }, h('button', { class: 'chip' + (todoFilter === 'all' ? ' on' : ''), onclick: () => { todoFilter = 'all'; render(); } }, 'All', h('b', {}, String(todos.length))),
    ...Object.entries(TODO_TYPES).filter(([k]) => counts[k]).map(([k, [ic, label]]) => h('button', { class: 'chip' + (todoFilter === k ? ' on' : ''), onclick: () => { todoFilter = k; render(); } }, icon(ic, 14), label, h('b', {}, String(counts[k])))));
  const item = list[0];
  const card = todoCard(item, list.length);
  chips.append(h('span', { id: 'fix-pending', class: 'fix-pending', hidden: true }));
  c.replaceChildren(h('div', { class: 'todo' }, chips, h('div', { class: 'stack' + (list.length > 1 ? ' more' : '') + (list.length > 2 ? ' more2' : '') }, card),
    h('div', { class: 'todo-keys' }, h('span', {}, h('kbd', {}, '←'), 'Later'), h('span', {}, h('kbd', {}, 'Enter'), 'Save'), h('span', {}, h('kbd', {}, 'Del'), 'Not needed'), h('span', {}, h('kbd', {}, 'Ctrl'), h('kbd', {}, 'V'), 'Paste image or link'))));
  paintFixPending();
}
function todoCard(item, left) {
  const isImg = item.type === 'cover' || item.type === 'artistpic';
  const [ic, label] = TODO_TYPES[item.type];
  let ready = false, draft = null; const inputs = {};   // the picture belongs to this card only
  const saveBtn = h('button', { class: 'solid big', disabled: true }, icon('check', 16), item.type === 'numbers' ? `Number 1 to ${item.tracks.length}` : item.type === 'clean' ? 'Fix it' : 'Save');
  const setReady = (v) => { ready = v; saveBtn.disabled = !v; };
  const card = h('div', { class: 'tcard' });
  const fly = (dir, then) => { card.classList.add(dir); setTimeout(then, 190); };
  const drop = (i) => { const k = todos.indexOf(i); if (k >= 0) todos.splice(k, 1); };
  const fresh = () => { if (todoStale) { todos = null; todoStale = false; } render(); };
  const later = () => fly('left', () => { drop(item); todos.push(item); fresh(); });
  const dismiss = () => fly('down', () => { drop(item); lib.todo.dismissed.push(item.id); api.saveTodo(lib.todo); fresh(); });
  const save = () => {
    if (!ready) return; setReady(false);
    // take the values now, hand the write to the background queue, move on to the next card
    const paths = item.tracks.map((t) => t.path), pic2 = draft, vals = {};
    for (const k of Object.keys(inputs)) vals[k] = inputs[k].value.trim();
    const cleanVal = cleanInput ? cleanInput.value.trim() : '';
    queueFix(item, async () => {
      if (item.type === 'cover') return applyResults(await api.setCover(paths, pic2.bytes));
      if (item.type === 'artistpic') { lib.artistImages = await api.setArtistImage(item.artist, pic2.bytes); return true; }
      if (item.type === 'numbers') { let ok = true, n = 1; for (const t of item.tracks) ok = applyResults(await api.writeTags([t.path], { track: n++ }, null)) && ok; return ok; }
      if (item.type === 'clean') {
        let ok = true;
        for (const wr of item.writes) { if (!wr.paths.length) continue; const fields = { [wr.field]: cleanVal };
          if (wr.field === 'title') { if (item.setArtist) fields.artist = item.setArtist; if (item.setTrack) fields.track = item.setTrack; }
          ok = applyResults(await api.writeTags(wr.paths, fields, null)) && ok; }
        return ok;
      }
      const fields = {}; for (const [k] of item.fields) if (vals[k]) fields[k] = vals[k];
      if (fields.artist) fields.albumArtist = fields.artist;
      return applyResults(await api.writeTags(paths, fields, null));
    });
    const day = new Date().toLocaleDateString('sv'); lib.todo.fixed = lib.todo.fixed || {}; lib.todo.fixed[day] = (lib.todo.fixed[day] || 0) + 1; lib.todo.total = (lib.todo.total || 0) + 1; api.saveTodo(lib.todo);
    fly('right', () => { drop(item); fresh(); });
  };
  saveBtn.addEventListener('click', save);

  let body, cleanInput = null;
  if (item.type === 'clean') {
    cleanInput = h('input', { type: 'text', class: 'field big-in', value: item.neu });
    cleanInput.addEventListener('input', () => setReady(!!cleanInput.value.trim() && cleanInput.value.trim() !== item.subject));
    cleanInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    const also = [item.setArtist ? `sets the artist to "${item.setArtist}"` : null, item.setTrack ? `sets track number ${item.setTrack}` : null].filter(Boolean).join(' and ');
    body = h('div', { class: 'tbody swap' }, h('div', { class: 'swap-old' }, item.subject), h('div', { class: 'swap-arrow' }, '↓'), cleanInput, also ? h('div', { class: 'cextra' }, 'Also ' + also) : null);
    todoKeys = {}; setReady(true); setTimeout(() => { cleanInput.focus(); cleanInput.setSelectionRange(cleanInput.value.length, cleanInput.value.length); }, 60);
  } else if (isImg) {
    const zone = h('div', { class: 'drop' + (item.type === 'artistpic' ? ' round' : '') }, icon('upload', 30), h('div', { class: 'drop-t' }, 'Drop an image here'), h('div', { class: 'drop-s' }, 'or press Ctrl+V'));
    const take = async (promise) => {
      zone.classList.add('busy');
      try { const img = await promise; draft = img; zone.replaceChildren(h('img', { src: img.url, alt: '' }), h('span', { class: 'dim-tag' }, `${img.w} × ${img.h}`)); zone.classList.add('filled'); setReady(true); }
      catch (e) { toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
      zone.classList.remove('busy', 'over');
    };
    card.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
    card.addEventListener('dragleave', (e) => { if (!card.contains(e.relatedTarget)) zone.classList.remove('over'); });
    card.addEventListener('drop', (e) => { e.preventDefault(); take(imageFromTransfer(e.dataTransfer)); });
    todoKeys = { paste: (e) => { const dt = e.clipboardData; const hasImg = [...dt.items].some((i) => i.type.startsWith('image/')); if (hasImg || firstUrl(dt.getData('text/plain'))) { e.preventDefault(); take(imageFromTransfer(dt)); } } };
    body = h('div', { class: 'tbody' }, zone, h('div', { class: 'drop-act' },
      h('button', { class: 'ghost', onclick: async () => { const p = await api.pickImage(); if (p) take(api.readImage(p).then((b) => toJpeg(new Blob([b])))); } }, 'Choose file'),
      h('button', { class: 'ghost', onclick: () => api.imageSearch(item.query) }, 'Search the web')));
  } else if (item.type === 'numbers') {
    body = h('div', { class: 'tbody' }, h('div', { class: 'numlist' }, item.tracks.slice(0, 7).map((t, i) => h('div', {}, h('b', {}, String(i + 1)), t.title)), item.tracks.length > 7 ? h('div', { class: 'more-n' }, `and ${item.tracks.length - 7} more, in file name order`) : null));
    setReady(true); todoKeys = {};
  } else {
    const rows = [];
    const refresh = () => setReady(item.fields.every(([k, , , , optional]) => optional || inputs[k].value.trim()) && (item.type !== 'year' || /^\d{4}$/.test(inputs.year.value.trim())));
    for (const [k, lab, hint, prefill, optional] of item.fields) {
      const el = h('input', { type: 'text', class: 'field', value: prefill || '', placeholder: optional ? lab + ' (optional)' : lab, inputmode: k === 'year' ? 'numeric' : null, maxlength: k === 'year' ? 4 : 200 });
      el.addEventListener('input', refresh); el.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); }); inputs[k] = el;
      rows.push(h('label', { class: 'trow' }, h('span', {}, lab), el, hint ? h('button', { class: 'hint', title: 'Use the folder name', onclick: (e) => { e.preventDefault(); el.value = hint; refresh(); } }, `Use "${hint}"`) : null));
    }
    const GENRES = ['Rock', 'Pop', 'Hip-Hop', 'R&B', 'Electronic', 'Jazz', 'Classical', 'Soul', 'Indie', 'Metal', 'Folk', 'Reggae', 'Soundtrack', 'Country'];
    const quick = item.type === 'genre' ? h('div', { class: 'gchips' }, GENRES.map((g) => h('button', { class: 'hint', onclick: () => { inputs.genre.value = g; refresh(); save(); } }, g))) : null;
    body = h('div', { class: 'tbody' }, rows, quick); todoKeys = {}; refresh();
    setTimeout(() => inputs[item.fields[0][0]] && inputs[item.fields[0][0]].focus(), 60);
  }
  todoKeys.later = later; todoKeys.dismiss = dismiss; todoKeys.save = save;
  const pic = item.cover ? artBox(item.cover, 160, item.subject) : null; if (pic) pic.classList.add('tthumb');
  card.append(h('div', { class: 'tkick' }, icon(ic, 15), item.title, h('span', { class: 'tleft' }, `${left} left`)),
    h('div', { class: 'thead' }, pic, h('div', {}, item.type === 'clean' ? null : h('div', { class: 'tsub-t' }, item.subject), h('div', { class: 'tsub' }, item.sub))), body,
    h('div', { class: 'tfoot' }, h('button', { class: 'ghost big', onclick: later }, 'Later'), h('button', { class: 'ghost big', onclick: dismiss }, item.type === 'clean' ? 'Keep as is' : 'Not needed'), saveBtn));
  // swipe: left = later, right = save
  let sx = null, dx = 0;
  card.addEventListener('pointerdown', (e) => { if (e.button !== 0 || e.target.closest('input,button,.drop')) return; sx = e.clientX; dx = 0; card.setPointerCapture(e.pointerId); card.classList.add('drag'); });
  card.addEventListener('pointermove', (e) => { if (sx == null) return; dx = e.clientX - sx; card.style.transform = `translateX(${dx}px) rotate(${dx / 28}deg)`; });
  const end = () => { if (sx == null) return; sx = null; card.classList.remove('drag'); card.style.transform = ''; if (dx < -120) later(); else if (dx > 120 && ready) save(); };
  card.addEventListener('pointerup', end); card.addEventListener('pointercancel', end);
  return card;
}
/* something is open over the page: its keys are not meant for the card behind it */
const covered = () => ['modal', 'connect', 'nowview', 'syncview', 'eq-panel', 'menu'].some((id) => !$(id).hidden);
document.addEventListener('paste', (e) => { if (view.name === 'todo' && todoKeys && todoKeys.paste && !covered()) todoKeys.paste(e); });
document.addEventListener('keydown', (e) => {
  if (view.name !== 'todo' || !todoKeys || covered()) return;
  if (e.key === 'Enter' && document.activeElement.matches('.tcard button:focus-visible, .chips button:focus-visible')) return;   // reached with Tab: press that button
  const typing = document.activeElement.tagName === 'INPUT' && document.activeElement.id !== 'seek' && document.activeElement.id !== 'volume';
  if (typing) return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); todoKeys.later(); }
  else if (e.key === 'ArrowRight' || e.key === 'Enter') { e.preventDefault(); e.stopImmediatePropagation(); todoKeys.save(); }
  else if (e.key === 'Delete') { e.preventDefault(); todoKeys.dismiss(); }
}, true);
window.addEventListener('dragover', (e) => e.preventDefault()); window.addEventListener('drop', (e) => e.preventDefault());

/* ---------- full screen player: cover in the middle, background in the cover's colours ---------- */
let nv = null, nvAnalyser = null, nvRaf = 0, nvPaletteFor = null;
async function coverPalette(url) {
  const img = new Image(); img.crossOrigin = 'anonymous'; img.src = url; await img.decode();
  const cv = new OffscreenCanvas(32, 32), cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(img, 0, 0, 32, 32);
  const d = cx.getImageData(0, 0, 32, 32).data, buckets = new Map();
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx < 28) continue;
    const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5), w = 0.25 + ((mx - mn) / 255) * 2.2;
    const k = buckets.get(key) || { w: 0, r: 0, g: 0, b: 0 }; k.w += w; k.r += r * w; k.g += g * w; k.b += b * w; buckets.set(key, k);
  }
  const cols = [...buckets.values()].sort((x, y) => y.w - x.w).map((k) => [k.r / k.w, k.g / k.w, k.b / k.w]);
  const pick = [];
  for (const c of cols) { if (pick.every((q) => Math.hypot(q[0] - c[0], q[1] - c[1], q[2] - c[2]) > 70)) pick.push(c); if (pick.length === 3) break; }
  if (!pick.length) return null;
  // black and white cover: keep it monochrome, with one warm tone so the background still has depth
  if (pick.every((c) => Math.max(...c) - Math.min(...c) < 26)) { const g = pick[0]; pick.length = 0; pick.push(g.map((v) => Math.min(255, v * 1.15 + 20)), [158, 142, 108], g.map((v) => v * 0.5)); }
  while (pick.length < 3) { const q = pick[pick.length - 1]; pick.push(q.map((v, i) => Math.max(0, Math.min(255, v * (pick.length === 1 ? 0.55 : 1.25) + (i === 2 ? 18 : 0))))); }
  return pick.map((c) => `rgb(${c.map(Math.round).join(',')})`);
}
function buildNow() {
  const clone = (id) => $(id).querySelector('svg').cloneNode(true);
  const btn = (id, cls, label, fn) => { const b = h('button', { class: cls, title: label, 'aria-label': label, onclick: fn }, clone(id)); return b; };
  const playBtn = h('button', { class: 'play nv-play', title: 'Play / Pause', 'aria-label': 'Play or pause', onclick: toggle }, ...[...$('play').querySelectorAll('svg')].map((x) => x.cloneNode(true)));
  nv = {
    blobs: [1, 2, 3, 4, 5].map(() => h('div', { class: 'nv-blob' })), e: [0, 0, 0],
    cover: h('div', { class: 'nv-cover' }, icon('music', 70)), title: h('div', { class: 'nv-title' }), sub: h('div', { class: 'nv-sub' }),
    seek: h('input', { type: 'range', class: 'range', min: 0, max: 1000, value: 0, 'aria-label': 'Position' }), cur: h('span', {}, '0:00'), dur: h('span', {}, '0:00'),
    shuffle: btn('shuffle', 'icon', 'Shuffle', () => $('shuffle').click()), repeat: btn('repeat', 'icon', 'Repeat', () => $('repeat').click()),
    next: h('div', { class: 'nv-next' }), seeking: false
  };
  nv.vol = h('input', { type: 'range', class: 'range', min: 0, max: 100, value: $('volume').value, 'aria-label': 'Volume' });
  const setVol = (v) => { $('volume').value = Math.max(0, Math.min(100, v)); $('volume').dispatchEvent(new Event('input')); };
  nv.vol.addEventListener('input', () => setVol(+nv.vol.value));
  nv.volBtn = h('button', { class: 'nv-volbtn', title: 'Volume. Click to keep the slider open, scroll to change.', 'aria-label': 'Volume', onclick: () => nv.volPill.classList.toggle('open') }, ...[...$('mute').querySelectorAll('svg')].map((x) => x.cloneNode(true)));
  nv.volPill = h('div', { class: 'nv-volpill' }, h('div', { class: 'nv-volslot' }, nv.vol), nv.volBtn);
  nv.volPill.addEventListener('wheel', (e) => { e.preventDefault(); setVol(+$('volume').value + (e.deltaY < 0 ? 4 : -4)); }, { passive: false });
  nv.outBtn = h('button', { class: 'nv-out', title: 'Audio output', onclick: (e) => { e.stopPropagation(); openOutputMenu(nv.outBtn); } }, $('output').querySelector('svg').cloneNode(true), h('span', {}, 'Output'));
  nv.seek.addEventListener('input', () => { nv.seeking = true; fillRange(nv.seek); });
  nv.seek.addEventListener('change', () => { if (audio.duration) audio.currentTime = (nv.seek.value / 1000) * audio.duration; nv.seeking = false; });
  nv.shade = h('div', { class: 'nv-shade' });
  nv.motionBtn = h('button', { class: 'nv-motion', onclick: () => nvSetMotion(!nvMotion) }, icon('sparkle', 15), 'Motion on');
  $('nowview').replaceChildren(...nv.blobs.map((b, i) => h('div', { class: 'nv-orbit o' + (i + 1) }, b)), nv.shade,
    h('button', { class: 'nv-close', title: 'Close (Esc)', onclick: closeNow }, icon('down', 22)), nv.motionBtn, nv.volPill, nv.outBtn,
    h('div', { class: 'nv-main' }, nv.cover, nv.title, nv.sub,
      h('div', { class: 'nv-seek' }, nv.cur, nv.seek, nv.dur),
      h('div', { class: 'nv-ctrl' }, nv.shuffle, btn('prev', 'icon lg', 'Previous', () => $('prev').click()), playBtn, btn('next', 'icon lg', 'Next', () => $('next').click()), nv.repeat)),
    h('aside', { class: 'nv-side' }, h('div', { class: 'nv-side-h' }, 'Up next'), nv.next));
}
function paintNow() {
  if (!nv || $('nowview').hidden) return;
  const t = queue[qi]; if (!t) return closeNow();
  nv.title.textContent = t.title;
  nv.sub.textContent = [t.kind === 'podcast' ? showName(t) : albumArtist(t), t.kind === 'podcast' ? '' : t.album].filter(Boolean).join(' · ');
  nv.shuffle.classList.toggle('on', shuffle); nv.repeat.classList.toggle('on', repeat);
  document.querySelectorAll('.nv-play').forEach((b) => b.classList.toggle('playing', !audio.paused)); $('nowview').classList.toggle('playing', !audio.paused);
  if (nvPaletteFor !== t.path) {
    nvPaletteFor = t.path;
    const url = artUrl(t, 600), img = h('img', { alt: '', src: url });
    const box = h('div', { class: 'nv-cover' }, icon(t.kind === 'audiobook' ? 'book' : t.kind === 'podcast' ? 'mic' : 'music', 70), img);
    img.addEventListener('load', () => img.classList.add('ready')); img.addEventListener('error', () => img.remove());
    nv.cover.replaceWith(box); nv.cover = box;
    const apply = (cols) => { cols = cols || ['rgb(70,72,80)', 'rgb(40,42,48)', 'rgb(96,90,74)']; nv.blobs.forEach((b, i) => b.style.setProperty('--c', cols[i % 3])); box.style.setProperty('--c', cols[0]); };
    coverPalette(url).then((c) => { if (nvPaletteFor === t.path) apply(c); }).catch(() => { if (nvPaletteFor === t.path) apply(null); });
  }
  const upcoming = queue.slice(qi + 1, qi + 7);
  nv.next.replaceChildren(...(upcoming.length ? upcoming.map((u, i) => h('button', { class: 'nv-row', onclick: () => { qi = qi + 1 + i; load(true); } }, thumb(u, u.title), h('div', { class: 'nv-rt' }, h('div', {}, u.title), h('div', { class: 's' }, u.kind === 'podcast' ? showName(u) : u.artist)), h('span', { class: 's' }, u.duration ? fmt(u.duration) : ''))) : [h('div', { class: 's nv-empty' }, shuffle ? 'Shuffle is on.' : 'End of the queue.')]));
  nvTick();
}
function nvTick() {
  if (!nv || $('nowview').hidden) return;
  if (!nv.seeking && audio.duration) { nv.seek.value = Math.round((audio.currentTime / audio.duration) * 1000); fillRange(nv.seek); }
  nv.cur.textContent = fmt(audio.currentTime); nv.dur.textContent = fmt(audio.duration || (queue[qi] || {}).duration);
}
/* the background breathes with the music: gentle, and it can be switched off */
const nvCalm = window.matchMedia('(prefers-reduced-motion: reduce)');
let nvMotion = true; try { nvMotion = localStorage.getItem('nvMotion') !== 'off'; } catch {}
function nvSetMotion(on) {
  nvMotion = on; try { localStorage.setItem('nvMotion', on ? 'on' : 'off'); } catch {}
  $('nowview').classList.toggle('still', !on);
  if (nv) { nv.motionBtn.classList.toggle('on', on); nv.motionBtn.title = on ? 'Background motion is on. Click to keep it still.' : 'Background is still. Click to let it move with the music.'; nv.motionBtn.lastChild.textContent = on ? 'Motion on' : 'Motion off'; }
  if (!nvRaf && nv && !$('nowview').hidden) nvRaf = requestAnimationFrame(nvDraw);
}
function nvDraw() {
  nvRaf = 0; if (!nv || $('nowview').hidden) return;
  const nowT = performance.now(), dt = Math.min(0.25, (nowT - (nv.last || nowT)) / 1000); nv.last = nowT;
  const ease = (tau) => 1 - Math.exp(-dt / tau);   // time based, so it feels the same at any frame rate
  let target = [0, 0, 0];
  if (nvMotion && nvAnalyser && !audio.paused && !nvCalm.matches) {
    const data = new Uint8Array(nvAnalyser.frequencyBinCount); nvAnalyser.getByteFrequencyData(data);
    const band = (a, b) => { let sum = 0; for (let i = a; i < b; i++) sum += data[i]; return sum / (b - a) / 255; };
    const inst = [band(1, 7), band(7, 40), band(40, 140)];
    nv.avg = (nv.avg || inst).map((v, i) => v + (inst[i] - v) * ease(2.5));
    target = inst.map((v, i) => Math.min(1, v * [0.3, 0.4, 0.6][i] + Math.max(0, v - nv.avg[i]) * [2.6, 2.8, 3.4][i]));
  }
  nv.e = nv.e.map((v, i) => v + (target[i] - v) * (!nvMotion ? ease(0.25) : ease(0.33)));   // same gentle easing up and down: a swell, not a flash
  const [bass, mid, high] = nv.e.map((v) => v * 1.6), B = nv.blobs;   // overall strength of the movement
  B[0].style.transform = `translate(${bass * 2.2}vmax, ${bass * 1.6}vmax) scale(${1 + bass * 0.16})`; B[0].style.opacity = 0.5 + bass * 0.14;
  B[1].style.transform = `translate(${-mid * 2.6}vmax, ${mid * 1.4}vmax) scale(${1 + mid * 0.14})`; B[1].style.opacity = 0.42 + mid * 0.16;
  B[2].style.transform = `translate(${high * 1.8}vmax, ${-high * 2.6}vmax) scale(${1 + high * 0.15})`; B[2].style.opacity = 0.44 + high * 0.16;
  B[3].style.transform = `translate(${-bass * 2}vmax, ${-mid * 2}vmax) scale(${0.9 + bass * 0.2})`; B[3].style.opacity = 0.3 + bass * 0.18;
  B[4].style.transform = `translate(${mid * 2.4}vmax, ${high * 2}vmax) scale(${0.88 + (mid + high) * 0.12})`; B[4].style.opacity = 0.28 + high * 0.18;
  nv.shade.style.opacity = 1 - bass * 0.08;
  // when motion is off, stop redrawing once everything has settled
  if (!nvMotion && nv.e.every((v) => v < 0.004)) return;
  nvRaf = requestAnimationFrame(nvDraw);
}
function openNow() {
  if (!queue[qi]) return toast('Play something first');
  if (!nv) buildNow();
  nvSetMotion(nvMotion); paintVolume();
  eqInit();
  if (eqCtx && !nvAnalyser) { try { nvAnalyser = eqCtx.createAnalyser(); nvAnalyser.fftSize = 512; nvAnalyser.smoothingTimeConstant = 0.72; eqBands[9].connect(nvAnalyser); } catch {} }
  if (eqCtx && eqCtx.state === 'suspended') eqCtx.resume();
  const v = $('nowview'); clearTimeout(nowTimer); v.hidden = false; requestAnimationFrame(() => v.classList.add('show'));
  nvPaletteFor = null; paintNow(); if (!nvRaf) nvRaf = requestAnimationFrame(nvDraw);
}
let nowTimer = 0;
function closeNow() { const v = $('nowview'); v.classList.remove('show'); clearTimeout(nowTimer); nowTimer = setTimeout(() => (v.hidden = true), 260); }
$('expand').addEventListener('click', openNow);
$('now-cover').addEventListener('click', openNow);
$('shuffle').addEventListener('click', () => setTimeout(paintNow)); $('repeat').addEventListener('click', () => setTimeout(paintNow));

/* ---------- delete from library (always asks first) ---------- */
ICONS.disc = ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M12 9.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5z', 'M12 5.500a6.500 6.500 0 0 1 6.500 6.500'];
ICONS.trash = ['M4 7h16', 'M9 7V4.500h6V7', 'M6.500 7l.8 12.500h9.400L17.500 7', 'M10 11v5', 'M14 11v5'];
ICONS.swap = ['M4 8h13', 'M14 4.500 17.500 8 14 11.500', 'M20 16H7', 'M10 12.500 6.500 16l3.500 3.500'];
function applyDeleted(paths) {
  if (!paths.length) return;
  const gone = new Set(paths), cur = queue[qi];
  lib.tracks = lib.tracks.filter((t) => !gone.has(t.path)); for (const p of paths) byPath.delete(p);
  if (cur && gone.has(cur.path)) { audio.pause(); audio.removeAttribute('src'); audio.load(); queue = []; qi = -1; showNow(); }
  else { queue = queue.filter((t) => !gone.has(t.path)); qi = cur ? queue.indexOf(cur) : -1; }
  const before = JSON.stringify(lib.replace);
  lib.replace = lib.replace.map((e) => ({ ...e, paths: e.paths.filter((p) => !gone.has(p)) })).filter((e) => e.paths.length);
  if (JSON.stringify(lib.replace) !== before) api.saveReplace(lib.replace);
  todos = null; selection.clear(); paintTodoCount(); paintReplaceCount(); render();
}
function deleteTracks(ts) {
  ts = ts.filter((t) => !t.missing); if (!ts.length) return;
  const size = ts.reduce((n, t) => n + (t.size || 0), 0), word = (n) => `${n} ${n === 1 ? 'file' : 'files'}`;
  const names = h('div', { class: 'del-list' }, ts.slice(0, 5).map((t) => h('div', {}, t.path)), ts.length > 5 ? h('div', { class: 's' }, `and ${ts.length - 5} more`) : null);
  const clean = (e) => String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  modal(h('h2', {}, `Delete ${word(ts.length)}?`), h('p', {}, `${mb(size)} will be removed from your library folder. They go to the trash if this drive has one.`), names,
    h('div', { class: 'modal-actions' }, h('button', { class: 'ghost', onclick: closeModal }, 'Cancel'), h('button', { class: 'solid danger-solid', onclick: async () => {
      closeModal(); toast(`Deleting ${word(ts.length)}…`, true);
      let r; try { r = await api.deleteFiles(ts.map((t) => t.path), false); } catch (e) { return toast('Could not delete: ' + clean(e)); }
      applyDeleted(r.deleted);
      if (r.needPermanent.length) {
        const left = r.needPermanent;
        return modal(h('h2', {}, 'This drive has no trash'), h('p', {}, `${word(left.length)} sit on a drive without a trash, which is usual for network drives. Delete them permanently? This cannot be undone.`),
          h('div', { class: 'modal-actions' }, h('button', { class: 'ghost', onclick: () => { closeModal(); toast(`Kept ${word(left.length)}`); } }, 'Keep them'), h('button', { class: 'solid danger-solid', onclick: async () => {
            closeModal(); toast('Deleting…', true);
            let r2; try { r2 = await api.deleteFiles(left, true); } catch (e) { return toast('Could not delete: ' + clean(e)); }
            applyDeleted(r2.deleted); toast(r2.failed.length ? `${word(r2.deleted.length)} deleted, ${r2.failed.length} could not be deleted` : `${word(r2.deleted.length + r.deleted.length)} deleted`);
          } }, 'Delete permanently')));
      }
      toast(r.failed.length ? `${word(r.deleted.length)} moved to the trash, ${r.failed.length} could not be deleted` : `${word(r.deleted.length)} moved to the trash`);
    } }, 'Delete')));
}

/* ---------- replace list: low-quality copies you want to swap for a proper version ---------- */
const inReplace = (t) => lib.replace.some((e) => e.paths.includes(t.path));
function paintReplaceCount() { const b = $('replace-count'); b.hidden = !lib.replace.length; b.textContent = String(lib.replace.length); }
function replaceItem(ts) {
  const all = ts.every(inReplace);
  return { label: all ? 'Remove from replace list' : 'Add to replace list', run: () => (all ? removeFromReplace(ts) : addToReplace(ts)) };
}
function addToReplace(ts, quiet) {
  const groups = new Map();
  for (const t of ts.filter((x) => !x.missing && !inReplace(x))) { const k = albumKeyOf(t) + (t.album ? '' : '\u0000' + t.path); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(t); }
  for (const [k, g] of groups) { const e = lib.replace.find((x) => x.id === k); if (e) e.paths.push(...g.map((t) => t.path)); else lib.replace.push({ id: k, artist: albumArtist(g[0]), album: g[0].album || g[0].title, paths: g.map((t) => t.path), added: Date.now() }); }
  api.saveReplace(lib.replace); paintReplaceCount(); if (view.name === 'replace') render();
  if (!quiet) toast(groups.size ? `Added to the replace list` : 'Already on the replace list');
}
function removeFromReplace(ts) {
  const gone = new Set(ts.map((t) => t.path));
  lib.replace = lib.replace.map((e) => ({ ...e, paths: e.paths.filter((p) => !gone.has(p)) })).filter((e) => e.paths.length);
  api.saveReplace(lib.replace); paintReplaceCount(); if (view.name === 'replace') render(); else toast('Removed from the replace list');
}
const fmtSet = (ts) => [...new Set(ts.map((t) => (t.format || '').toUpperCase()))].join(', ');
function vReplace(c) {
  const rows = lib.replace.map((e) => ({ e, ts: e.paths.map((p) => byPath.get(p)).filter(Boolean) })).filter((x) => x.ts.length);
  const total = rows.reduce((n, x) => n + x.ts.reduce((m, t) => m + t.size, 0), 0);
  const listed = new Set(lib.replace.flatMap((e) => e.paths));
  const sugg = music().filter((t) => t.duration >= prefs.longMin * 60 && !listed.has(t.path)).sort((a, b) => cmp(albumArtist(a), albumArtist(b)) || cmp(a.title, b.title));
  const copy = async () => { const text = rows.map((x) => `${x.e.artist} - ${x.e.album}`).join('\n'); try { await navigator.clipboard.writeText(text); toast('List copied'); } catch { toast('Could not copy'); } };
  setHead('Replace list', rows.length ? `${rows.length} to replace · ${mb(total)} of old copies` : 'Copies you want to swap for a proper version', rows.length ? [h('button', { class: 'ghost', onclick: copy }, 'Copy as text')] : []);
  const root = h('div', { class: 'rp' });
  if (!rows.length) root.append(h('div', { class: 'rp-empty' }, h('div', { class: 'opt-ic' }, icon('swap', 18)), h('div', {}, h('b', {}, 'Nothing on the list yet.'), ' Right-click an album or track and choose "Add to replace list". Rip the CD or buy the download later, then delete the old copy from here.')));
  for (const { e, ts } of rows) {
    const dur = ts.reduce((n, t) => n + (t.duration || 0), 0), size = ts.reduce((n, t) => n + t.size, 0);
    root.append(h('div', { class: 'rp-row' }, thumb(ts.find((t) => t.hasArt) || ts[0], e.album),
      h('div', { class: 'rp-t' }, h('div', { class: 'rp-name' }, e.album), h('div', { class: 's' }, `${e.artist} · ${fmtSet(ts)} · ${fmt(dur)} · ${mb(size)} · ${ts.length} ${ts.length === 1 ? 'file' : 'files'}`)),
      h('button', { class: 'ghost', onclick: () => api.webSearch(`${e.artist === 'Unknown artist' ? '' : e.artist} ${e.album} CD`) }, 'Find the CD'),
      h('button', { class: 'ghost', onclick: () => playList(ts, 0) }, 'Play'),
      h('button', { class: 'ghost danger', onclick: () => deleteTracks(ts) }, 'Delete old copy…'),
      h('button', { class: 'ghost', title: 'Take off the list, keep the files', onclick: () => removeFromReplace(ts) }, 'Remove')));
  }
  if (sugg.length) {
    root.append(h('div', { class: 'rp-h' }, h('span', {}, `Whole albums in one file (${sugg.length})`), h('button', { class: 'ghost', onclick: () => addToReplace(sugg) }, 'Add all')),
      h('div', { class: 's rp-note' }, `Music files longer than ${prefs.longMin} minutes, usually a full album saved as one track.`));
    for (const t of sugg) root.append(h('div', { class: 'rp-row dim' }, thumb(t, t.title), h('div', { class: 'rp-t' }, h('div', { class: 'rp-name' }, t.album || t.title), h('div', { class: 's' }, `${albumArtist(t)} · ${(t.format || '').toUpperCase()}${t.bitrate ? ' ' + t.bitrate + ' kbps' : ''} · ${fmt(t.duration)} · ${mb(t.size)}`)), h('button', { class: 'ghost', onclick: () => addToReplace([t], true) }, 'Add to list')));
  }
  c.replaceChildren(root);
}
function offerReplaceAfterRip(album, artist) {
  const norm = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const a = norm(album); if (a.length < 3) return;
  const hit = lib.replace.find((e) => { const b = norm(e.album); return b.length >= 3 && (b.includes(a) || a.includes(b)); });
  if (!hit) return;
  const ts = hit.paths.map((p) => byPath.get(p)).filter(Boolean); if (!ts.length) return;
  modal(h('h2', {}, 'Replace the old copy?'), h('p', {}, `"${album}" is now in your library as FLAC. Your replace list has an old copy of "${hit.album}" (${ts.length} ${ts.length === 1 ? 'file' : 'files'}, ${mb(ts.reduce((n, t) => n + t.size, 0))}).`),
    h('div', { class: 'modal-actions' }, h('button', { class: 'ghost', onclick: closeModal }, 'Keep both'), h('button', { class: 'solid', onclick: () => { closeModal(); deleteTracks(ts); } }, 'Delete the old copy…')));
}

/* ---------- audio CD: rip to FLAC ---------- */
let cd = { info: { present: false }, meta: null, candidates: [], pick: 0, cover: null, coverUrl: null, job: null, result: null, looked: false, note: '', opts: { verify: true, strict: true, audiobook: false, eject: true } };
try { Object.assign(cd.opts, JSON.parse(localStorage.getItem('cdOpts') || '{}')); } catch {}
function paintCdNav() { $('nav-cd').hidden = !cd.info.present && !cd.result && !cd.job; $('cd-badge').textContent = cd.job ? ` ${Math.floor((cd.job.overall || 0) * 100)}%` : ''; }
function cdDefaults() { return { album: 'Unknown album', artist: 'Unknown artist', year: '', genre: '', tracks: cd.info.tracks.map((t) => ({ n: t.n, title: `Track ${String(t.n).padStart(2, '0')}`, artist: '', on: true, seconds: t.seconds })) }; }
function cdApply(i) {
  const cnd = cd.candidates[i]; if (!cnd) return; cd.pick = i;
  cd.meta = { album: cnd.album, artist: cnd.artist || 'Unknown artist', year: cnd.year || '', genre: cd.meta ? cd.meta.genre : '',
    tracks: cd.info.tracks.map((t, k) => ({ n: t.n, title: (cnd.tracks[k] && cnd.tracks[k].title) || `Track ${String(t.n).padStart(2, '0')}`, artist: (cnd.tracks[k] && cnd.tracks[k].artist) || '', on: true, seconds: t.seconds })) };
}
async function cdSetCover(promise) { try { const img = await promise; if (cd.coverUrl) URL.revokeObjectURL(cd.coverUrl); cd.cover = img.bytes; cd.coverUrl = img.url; if (view.name === 'cd') render(); } catch { toast('That image could not be used'); } }
async function cdLookup() {
  const id = cd.info.discId; cd.note = 'Looking up the album…'; if (view.name === 'cd') render();
  const r = await api.cdLookup().catch((e) => ({ candidates: [], error: String(e.message || e) }));
  if (cd.info.discId !== id) return;
  cd.candidates = r.candidates || [];
  if (cd.candidates.length) { cdApply(0); cd.note = cd.candidates[0].exact ? 'Names from MusicBrainz, matched by this disc\'s fingerprint.' : 'Names from MusicBrainz, matched by track lengths. Please check them.';
    api.cdCover(cd.candidates[0].mbid).then((bytes) => { if (bytes && cd.info.discId === id && !cd.cover) cdSetCover(toJpeg(new Blob([bytes]))); }); }
  else cd.note = r.error ? 'Could not reach MusicBrainz. Fill in the names yourself, or try again.' : 'This disc is not in MusicBrainz. Fill in the names yourself.';
  if (view.name === 'cd') render();
}
api.onCdChanged((info) => {
  const same = info.present && cd.info.present && info.discId === cd.info.discId;
  if (!info.present) { const had = cd.info.present; cd.info = { ...cd.info, present: false }; cd.meta = null; cd.candidates = []; cd.cover = null; cd.coverUrl = null; cd.looked = false; if (had && !cd.result) toast('CD removed'); if (view.name === 'cd') { if (cd.result) render(); else goRoot('albums'); } }
  else { cd.info = { ...cd.info, ...info }; if (!same) { cd.meta = null; cd.candidates = []; cd.cover = null; cd.coverUrl = null; cd.looked = false; cd.result = null; toast('Audio CD found. Open "Audio CD" in the sidebar to rip it.'); if (view.name === 'cd') render(); } }
  paintCdNav();
});
api.onCdProgress((p) => {
  if (!cd.job) return; cd.job = p; paintCdNav();
  const el = (id) => document.getElementById(id); if (!el('cd-now')) return;
  const phase = { read: 'Reading', verify: 'Reading again to compare', encode: 'Encoding to FLAC', done: 'Done' }[p.phase] || '';
  el('cd-now').textContent = `${String(p.n).padStart(2, '0')}  ${p.title}`; el('cd-phase').textContent = `${phase} · track ${p.i + 1} of ${p.count}`;
  el('cd-tfill').style.width = (p.frac || 0) * 100 + '%'; el('cd-ofill').style.width = (p.overall || 0) * 100 + '%'; el('cd-pct').textContent = Math.floor((p.overall || 0) * 100) + '%';
});
api.cdGet().then((info) => { cd.info = info; paintCdNav(); }).catch(() => {});
document.addEventListener('paste', (e) => { if (view.name !== 'cd' || cd.job || cd.result || !$('modal').hidden || document.activeElement.tagName === 'INPUT') return; const dt = e.clipboardData; if ([...dt.items].some((i) => i.type.startsWith('image/')) || firstUrl(dt.getData('text/plain'))) { e.preventDefault(); cdSetCover(imageFromTransfer(dt)); } });

async function cdStart() {
  const m = cd.meta, tracks = m.tracks.filter((t) => t.on);
  if (!tracks.length) return toast('Tick at least one track');
  try { localStorage.setItem('cdOpts', JSON.stringify(cd.opts)); } catch {}
  cd.job = { overall: 0, frac: 0, n: tracks[0].n, title: tracks[0].title, i: 0, count: tracks.length, phase: 'read' }; cd.result = null; paintCdNav(); render();
  let res;
  try { res = await api.cdRip({ album: m.album.trim() || 'Unknown album', artist: m.artist.trim() || 'Unknown artist', year: m.year.trim(), genre: m.genre.trim(), cover: cd.cover, verify: cd.opts.verify, strict: cd.opts.strict, audiobook: cd.opts.audiobook, eject: cd.opts.eject, tracks: tracks.map((t) => ({ n: t.n, title: t.title, artist: t.artist })) }); }
  catch (e) { res = { error: String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), ripped: [], failed: [], unverified: [] }; }
  cd.job = null; cd.result = { ...res, album: m.album, artist: m.artist, audiobook: cd.opts.audiobook }; paintCdNav();
  setLib(await api.get());
  if (view.name !== 'cd') toast(res.error ? 'CD rip failed' : `CD rip finished: ${num(res.ripped.length, 'tracks')}`);
  if (res.ripped && res.ripped.length) offerReplaceAfterRip(m.album, m.artist);
}
function vCd(c) {
  const info = cd.info;
  if (!info.present && !cd.result) { setHead('Audio CD', ''); c.replaceChildren(empty('No audio CD in the drive', 'Put a disc in. It shows up here by itself.'), h('div', { class: 'empty' }, h('button', { class: 'ghost', onclick: async () => { cd.info = await api.cdRecheck(); paintCdNav(); render(); } }, 'Check again'))); return; }
  setHead('Audio CD', info.present ? `${info.model || 'CD drive'} · ${num(info.tracks.length, 'tracks')} · ${fmt(info.tracks.reduce((n, t) => n + t.seconds, 0))}` : 'Disc ejected', cd.job || !info.present ? [] : [h('button', { class: 'ghost', onclick: () => api.cdEject() }, 'Eject')]);
  const m = cd.meta || cd.result || {};
  const coverBox = h('div', { class: 'cd-cover' }, icon('disc', 56), cd.coverUrl ? h('img', { src: cd.coverUrl, alt: '' }) : null);

  if (cd.job) {
    const p = cd.job;
    c.replaceChildren(h('div', { class: 'cd' }, h('div', { class: 'cd-top' }, coverBox, h('div', { class: 'cd-prog' },
      h('div', { class: 'cd-k' }, 'Ripping to FLAC'), h('div', { class: 'cd-album' }, m.album), h('div', { class: 's' }, m.artist),
      h('div', { class: 'cd-now', id: 'cd-now' }, `${String(p.n).padStart(2, '0')}  ${p.title}`), h('div', { class: 's', id: 'cd-phase' }, 'Starting…'),
      h('div', { class: 'bar' }, h('div', { id: 'cd-tfill' })),
      h('div', { class: 'cd-overall' }, h('span', {}, 'Whole disc'), h('span', { id: 'cd-pct' }, Math.floor((p.overall || 0) * 100) + '%')), h('div', { class: 'bar thick' }, h('div', { id: 'cd-ofill' })),
      h('div', { class: 's cd-hint' }, cd.opts.verify ? 'Every track is read twice and compared, so this takes about twice as long as a plain copy. You can keep using the app.' : 'You can keep using the app while this runs.'),
      h('div', { class: 'modal-actions left' }, h('button', { class: 'ghost', onclick: (e) => { api.cdCancel(); e.currentTarget.disabled = true; e.currentTarget.textContent = 'Stopping…'; } }, 'Cancel'))))));
    return;
  }
  if (cd.result) {
    const r = cd.result, ok = !r.error && r.ripped.length && !r.failed.length;
    const key = (r.audiobook ? r.artist : r.artist) + '\u0000' + r.album;
    c.replaceChildren(h('div', { class: 'cd' }, h('div', { class: 'cd-top' }, coverBox, h('div', { class: 'cd-prog' },
      h('div', { class: 'cd-k ' + (ok ? 'ok' : 'warn') }, r.error ? 'Rip failed' : r.cancelled ? 'Rip stopped' : ok ? 'Rip finished' : 'Finished with problems'), h('div', { class: 'cd-album' }, r.album), h('div', { class: 's' }, r.artist),
      h('div', { class: 'cd-sum' }, r.error ? r.error : `${r.ripped.length} ${r.ripped.length === 1 ? 'track' : 'tracks'} saved as FLAC in ${r.dir}.` + (cd.opts.verify && r.ripped.length ? (r.unverified.length ? ` ${r.unverified.length} could not be confirmed by a second read.` : ' Every track was confirmed by two matching reads.') : '')),
      r.failed.length ? h('div', { class: 'del-list' }, r.failed.map((f) => h('div', {}, `Track ${String(f.n).padStart(2, '0')} ${f.title}: ${f.why}`))) : null,
      r.unverified.length ? h('div', { class: 'del-list' }, r.unverified.map((f) => h('div', {}, `Not confirmed: ${String(f.n).padStart(2, '0')} ${f.title}`))) : null,
      h('div', { class: 'modal-actions left' }, r.ripped.length ? h('button', { class: 'solid', onclick: () => goRoot(r.audiobook ? 'book' : 'album', key) }, r.audiobook ? 'Open the book' : 'Open the album') : null,
        info.present ? h('button', { class: 'ghost', onclick: () => { cd.result = null; render(); } }, 'Back to the disc') : h('button', { class: 'ghost', onclick: () => { cd.result = null; cd.cover = null; cd.coverUrl = null; paintCdNav(); goRoot('albums'); } }, 'Close'), info.present ? h('button', { class: 'ghost', onclick: () => api.cdEject() }, 'Eject') : null)))));
    return;
  }
  if (info.tools && (!info.tools.cdparanoia || !info.tools.flac)) {
    const missing = ['cdparanoia', 'flac'].filter((k) => !info.tools[k]).join(' ');
    c.replaceChildren(h('div', { class: 'empty' }, h('h2', {}, 'Two small tools are needed'), `Ripping uses the standard Linux tools for reading and encoding CDs. Missing: ${missing}. Install them once in a terminal:`, h('pre', { class: 'cmd' }, `sudo dnf install ${missing}`),
      h('button', { class: 'solid', onclick: async () => { cd.info = await api.cdRecheck(); render(); } }, 'Check again'))); return;
  }
  if (!cd.meta) { cd.meta = cdDefaults(); if (!cd.looked) { cd.looked = true; cdLookup(); } }
  const m2 = cd.meta;
  const field = (label, key, attrs = {}) => { const el = h('input', { type: 'text', class: 'field', value: m2[key], ...attrs }); el.addEventListener('input', () => { m2[key] = el.value; dest.textContent = destText(); }); return h('label', { class: 'cd-f' }, h('span', {}, label), el); };
  const destText = () => `Goes to ${cd.opts.audiobook ? lib.audiobookFolder : 'your music'} / ${m2.artist || 'Unknown artist'} / ${m2.album || 'Unknown album'}`;
  const dest = h('div', { class: 's' }, destText());
  const pickSel = cd.candidates.length > 1 ? dropdown(cd.candidates.map((x, i) => [i, `${x.album} · ${x.artist}${x.year ? ' · ' + x.year : ''}${x.country ? ' ' + x.country : ''} · ${num(x.tracks.length, 'tracks')}`]), cd.pick, (v) => {
    cdApply(v); const id = cd.info.discId; cd.cover = null; cd.coverUrl = null; api.cdCover(cd.candidates[cd.pick].mbid).then((b) => { if (b && cd.info.discId === id) cdSetCover(toJpeg(new Blob([b]))); }); render();
  }, 'cd-pick') : null;
  const various = m2.tracks.some((t) => t.artist && t.artist !== m2.artist);
  const table = h('div', { class: 'cd-tracks' }, m2.tracks.map((t) => {
    const box = h('input', { type: 'checkbox', class: 'box' }); box.checked = t.on; box.addEventListener('change', () => { t.on = box.checked; go2.lastChild.textContent = goLabel(); });
    const title = h('input', { type: 'text', class: 'field', value: t.title }); title.addEventListener('input', () => (t.title = title.value));
    const art = various ? h('input', { type: 'text', class: 'field', value: t.artist, placeholder: 'Artist' }) : null; if (art) art.addEventListener('input', () => (t.artist = art.value));
    return h('div', { class: 'cd-tr' + (various ? ' va' : '') }, box, h('span', { class: 'n' }, String(t.n).padStart(2, '0')), title, art, h('span', { class: 'len' }, fmt(t.seconds)));
  }));
  const goLabel = () => { const n = m2.tracks.filter((t) => t.on).length; return `Rip ${n} ${n === 1 ? 'track' : 'tracks'} to FLAC`; };
  const go2 = h('button', { class: 'solid big', onclick: cdStart }, icon('disc', 16), goLabel());
  coverBox.addEventListener('dragover', (e) => { e.preventDefault(); coverBox.classList.add('over'); }); coverBox.addEventListener('dragleave', () => coverBox.classList.remove('over'));
  coverBox.addEventListener('drop', (e) => { e.preventDefault(); cdSetCover(imageFromTransfer(e.dataTransfer)); });
  c.replaceChildren(h('div', { class: 'cd' },
    h('div', { class: 'cd-top' },
      h('div', {}, coverBox, h('div', { class: 'cd-cover-act' }, h('button', { class: 'ghost', onclick: async () => { const p = await api.pickImage(); if (p) cdSetCover(api.readImage(p).then((b) => toJpeg(new Blob([b])))); } }, 'Choose cover'), h('span', { class: 's' }, 'or drop / paste one'))),
      h('div', { class: 'cd-form' }, h('div', { class: 'cd-note' }, cd.note, cd.candidates.length || cd.note.startsWith('Looking') ? null : h('button', { class: 'hint', onclick: cdLookup }, 'Look up again')), pickSel,
        field('Album', 'album'), field(cd.opts.audiobook ? 'Author' : 'Artist', 'artist'), h('div', { class: 'cd-two' }, field('Year', 'year', { maxlength: 4, inputmode: 'numeric' }), field('Genre', 'genre')), dest)),
    h('section', { class: 'panel cd-opts' },
      toggleRow('check', 'Read every track twice and compare', 'Catches read errors a single pass can miss. Takes about twice as long.', cd.opts.verify, (v) => (cd.opts.verify = v)),
      toggleRow('disc', 'Strict on damaged spots', 'A track with an unreadable spot fails instead of being saved with a glitch.', cd.opts.strict, (v) => (cd.opts.strict = v)),
      toggleRow('book', 'This is an audiobook', 'Saves into your Audiobooks folder and tags it as one.', cd.opts.audiobook, (v) => { cd.opts.audiobook = v; render(); }),
      toggleRow('device', 'Eject when finished', 'Only if every track came out clean.', cd.opts.eject, (v) => (cd.opts.eject = v))),
    h('div', { class: 'cd-head' }, h('span', {}, 'Tracks'), go2), table));
}

/* closing the window waits for unfinished saves, so no file is left half written */
let busySaves = 0;
api.onWantClose(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const open2 = () => pendingFix.size + busySaves;
  if (cd.job) { api.cdCancel(); modal(h('h2', {}, 'Stopping the CD rip'), h('p', {}, 'Tracks that are already finished stay in your library.')); while (cd.job) await sleep(200); }
  if (syncJob && syncJob.running) { api.devCancel(); modal(h('h2', {}, 'Stopping the sync'), h('p', {}, 'Finishing the current file, then closing. Everything copied so far is kept.')); while (syncJob && syncJob.running) await sleep(200); }
  if (open2()) { const p = h('p', {}, ''); modal(h('h2', {}, 'Finishing your changes'), p, h('p', {}, 'Music closes by itself as soon as they are written.')); while (open2()) { p.textContent = `${open2()} ${open2() === 1 ? 'save is' : 'saves are'} still being written to your files.`; await sleep(250); } }
  remember(false); saveQueue();
  api.quitNow();
});

/* ---------- custom window header ---------- */
if (location.search.includes('frame=system')) document.body.classList.add('sysframe');
$('tb-min').addEventListener('click', () => api.winMinimize());
$('tb-max').addEventListener('click', async () => document.body.classList.toggle('maximized', await api.winMaximize()));
$('tb-close').addEventListener('click', () => api.winClose());
api.onWinState((st) => { document.body.classList.toggle('maximized', st.maximized); document.body.classList.toggle('blurred', !st.focused); });

/* ---------- library actions ---------- */
async function choose() { while (pendingFix.size + busySaves) await new Promise((r) => setTimeout(r, 200)); dev = null; $('scan-status').textContent = 'Opening…'; const s = await api.choose(); if (s) { backStack = []; view = { name: 'albums', arg: null }; setLib(s); } else $('scan-status').textContent = ''; }
$('rescan').addEventListener('click', async () => { if (lib.root) try { setLib(await api.rescan()); } catch (e) { toast('Could not rescan: ' + e.message); } });
$('search').addEventListener('input', (e) => { query = e.target.value.trim(); selection.clear(); render(); });
api.onScan((p) => { $('scan-status').textContent = p.phase === 'offline' ? 'Folder not reachable' : p.phase === 'listing' ? 'Looking for files…' : p.phase === 'reading' ? `Reading tags ${p.done} / ${p.total}` : `${p.total} files${p.changed ? `, ${p.changed} updated` : ''}`; });
api.onUpdated((s) => setLib(s, view.name === 'todo' && !!todos && !!document.querySelector('.tcard')));
document.querySelectorAll('.nav[data-view]').forEach(decorateNav);
onPrefs((what) => { if (what === 'look' && !$('eq-panel').hidden) eqRender(); });
/* updates: quiet until a new version is ready, then one row in the sidebar */
let update = { status: 'off' };
const updateRow = $('update-ready'); updateRow.replaceChildren(h('span', { class: 'nav-ic place t-green' }, icon('download', 16)), h('span', { class: 'nav-t' }, 'Update ready')); updateRow.title = 'Update ready';
updateRow.addEventListener('click', () => updateDialog());
function setUpdate(s) { update = s; updateRow.hidden = s.status !== 'ready'; if (view.name === 'settings' && $('update-line')) paintUpdate(); }
function updateDialog() {
  const items = update.notes.split('\n').map((l) => l.trim()).filter(Boolean);
  modal(h('h2', {}, `Music ${update.version} is ready`),
    items.length ? h('div', { class: 'whats-new' }, items.map((l) => (/^[-*] /.test(l) ? h('div', { class: 'li' }, l.slice(2)) : h('p', {}, l.replace(/^#+ */, ''))))) : null,
    h('p', {}, 'It is installed when you close Music. Restart now to use it right away. The queue and your spot are kept.'),
    h('div', { class: 'modal-actions' }, h('button', { class: 'ghost', onclick: closeModal }, 'Later'), h('button', { class: 'solid', onclick: () => { closeModal(); api.restart(); } }, 'Restart and update')));
}
api.onUpdate(setUpdate); api.updateState().then(setUpdate);
api.get().then(setLib);
