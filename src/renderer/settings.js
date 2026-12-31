'use strict';
/* One icon and tone per place, shown in the sidebar and in the page head. */
const PLACES = { albums: ['album', 'violet'], artists: ['user', 'blue'], tracks: ['music', 'accent'], shows: ['mic', 'green'], episodes: ['episodes', 'green'], books: ['book', 'red'], playlist: ['list', 'violet'], todo: ['sparkle', 'amber'], replace: ['swap', 'amber'], device: ['device', 'blue'], cd: ['disc', 'violet'], settings: ['gear', 'plain'] };
function placeIcon(name, size) {
  Object.assign(ICONS, {
    album: ['M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z', 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z', 'M12 11.900v.2'],
    episodes: ['M4 6h16', 'M4 12h9', 'M4 18h9', 'M17 12.500v6l4.500-3z'],
    gear: ['M4 7h9', 'M17 7h3', 'M15 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4z', 'M4 17h3', 'M11 17h9', 'M9 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4z'],
    palette: ['M12 3a9 9 0 1 0 0 18c1.200 0 1.800-.9 1.800-1.800 0-1.300-1-1.600-1-2.700 0-.8.7-1.500 1.500-1.500H17a4 4 0 0 0 4-4c0-4.400-4-8-9-8z', 'M7.500 11.500v.1', 'M10 7.500v.1', 'M14.500 7.500v.1'],
    sun: ['M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z', 'M12 3v1.500', 'M12 19.500V21', 'M3 12h1.500', 'M19.500 12H21', 'M5.600 5.600l1 1', 'M17.400 17.400l1 1', 'M5.600 18.400l1-1', 'M17.400 6.600l1-1'],
    zoom: ['M10.500 4a6.500 6.500 0 1 0 0 13 6.500 6.500 0 0 0 0-13z', 'M20 20l-4.800-4.800', 'M10.500 8v5', 'M8 10.500h5'],
    frame: ['M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z', 'M4 9h16'],
    speed: ['M5 18a9 9 0 1 1 14 0', 'M12 14l4-4.500'], folder: ['M4 6.500A1.500 1.500 0 0 1 5.500 5H9l2.200 2.500h7.300A1.500 1.500 0 0 1 20 9v8.500a1.500 1.500 0 0 1-1.500 1.500h-13A1.500 1.500 0 0 1 4 17.500z'],
    bell: ['M6 16V11a6 6 0 0 1 12 0v5l1.500 2h-15z', 'M10 20.500h4'], sliders: ['M6 4v5', 'M6 13v7', 'M12 4v9', 'M12 17v3', 'M18 4v2', 'M18 10v10', 'M4.500 11h3', 'M10.500 15h3', 'M16.500 8h3']
  });
  const [ic, tone] = PLACES[{ album: 'albums', artist: 'artists', show: 'shows', book: 'books' }[name] || name] || PLACES.albums;
  const el = h('span', { class: 'place t-' + tone }, icon(ic, size)); return el;
}
function decorateNav(b) {
  if (b.querySelector('.nav-ic')) return;
  const text = [...b.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim()); if (!text) return;
  const name = text.textContent.trim(); b.title = name; b.setAttribute('aria-label', name);
  text.replaceWith(h('span', { class: 'nav-t' }, name));
  const ic = placeIcon(b.dataset.pl ? 'playlist' : b.dataset.view, 15); ic.classList.add('nav-ic'); b.prepend(ic);
}

/* The Lookouts stand on the finished Fix-ups page: happy by day, asleep from 22:00 to 06:00. */
function lookouts() {
  const u = 44, hour = new Date().getHours(), asleep = hour >= 22 || hour < 6, H = 2.3 * u;
  const five = [['--acc-pop', 1.12, 2.1, .30], ['--tg-pop', .86, 1.8, .43], ['--tv-pop', .92, 1.55, .34], ['--tb-pop', 1.34, 1.2, .67], ['--tr-pop', .8, .98, .26]];
  const svg = svgEl('svg', { class: 'lookouts' + (asleep ? ' asleep' : ''), 'aria-hidden': 'true' }); let x = 4;
  five.forEach(([tint, w, hgt, r], i) => {
    const W = w * u, Y = H - hgt * u, R = r * u, cx = x + W / 2, ey = Y + Math.max(hgt * .22, .36) * u, e = .2 * u, a = .11 * u, g = svgEl('g', {}); g.style.setProperty('--k', i);
    const body = svgEl('path', { d: `M${x} ${H}V${Y + R}a${R} ${R} 0 0 1 ${R} ${-R}h${W - 2 * R}a${R} ${R} 0 0 1 ${R} ${R}V${H}z` }); body.style.fill = `var(${tint})`; g.append(body);
    for (const s of [-1, 1]) g.append(svgEl('path', { class: 'eye', d: `M${cx + s * e - a} ${ey}q${a} ${asleep ? a * 1.1 : -a * 1.5} ${2 * a} 0` }));
    if (!asleep) g.append(svgEl('path', { class: 'mouth', d: `M${cx - .13 * u} ${ey + .17 * u}h${.26 * u}a${.13 * u} ${.13 * u} 0 0 1 ${-.26 * u} 0z` }));
    svg.append(g); x += W - .07 * u;
  });
  svg.setAttribute('viewBox', `0 -14 ${x + 8} ${H + 14}`); svg.setAttribute('width', x + 8); svg.setAttribute('height', H + 14); return svg;
}

/* ---------- settings page ---------- */
let cfg = null;
function setRow(ic, title, sub, control, stacked) { return h('div', { class: 'opt' + (stacked ? ' stackd' : '') }, h('div', { class: 'opt-ic' }, icon(ic, 17)), h('div', { class: 'opt-t' }, h('div', {}, title), h('div', { class: 's' }, sub)), control); }
function folderField(value, fallback, key) {
  const el = h('input', { type: 'text', class: 'field mid', value, 'aria-label': 'Folder name', spellcheck: 'false' });
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.blur(); });
  el.addEventListener('change', async () => { const v = el.value.trim() || fallback; setLib(await api.cfgSet({ [key]: v })); toast(`Now looking in the "${lib[key]}" folder`); });
  return el;
}
/* the update line changes while a download runs, without rebuilding the page */
function paintUpdate() {
  const u = update, line = $('update-line'), btn = $('update-btn'); if (!line) return;
  line.textContent = { off: 'This copy does not update itself. New versions are on GitHub.', idle: 'New versions come from GitHub.', checking: 'Looking for a new version…', none: 'You have the latest version.', loading: `Downloading version ${u.version}, ${u.percent} %`, ready: `Version ${u.version} is ready.`, error: `Could not update. ${u.error || ''}`.trim() }[u.status];
  btn.textContent = u.status === 'off' ? 'Open releases' : u.status === 'ready' ? 'Restart and update' : 'Check now';
  btn.disabled = u.status === 'checking' || u.status === 'loading';
  btn.onclick = () => (u.status === 'off' ? api.updatePage() : u.status === 'ready' ? updateDialog() : api.updateCheck());
}
async function vSettings(c) {
  setHead('Settings', 'Kept on this computer. Your music files are not affected.');
  if (!cfg) { cfg = await api.cfgGet(); if (view.name !== 'settings') return; }
  const keep = c.querySelector('.set') ? c.scrollTop : 0, again = () => render();
  const root = h('div', { class: 'set' });
  const card = (ic, title, ...kids) => root.append(h('section', { class: 'panel' }, cardHead(ic, title), kids));
  const n = (list, one, many) => `${list.length} ${list.length === 1 ? one : many}`;

  const swatches = () => {
    const box = h('div', { class: 'swatches' });
    const add = (id, name, hex) => { const b = h('button', { class: 'swatch' + (prefs.accent === id ? ' on' : ''), title: name, 'aria-label': name, 'aria-pressed': prefs.accent === id ? 'true' : 'false', onclick: () => { setPref('accent', id); again(); } }, icon('check', 14)); b.style.background = hex; box.append(b); };
    for (const [id, [name, hex]] of Object.entries(ACCENTS)) add(id, name, hex);
    if (prefs.accent === 'custom') add('custom', 'Custom', prefs.custom);
    const hex = h('input', { type: 'text', class: 'field hex', placeholder: '#4353e0', maxlength: 7, 'aria-label': 'Custom colour', spellcheck: 'false', value: prefs.accent === 'custom' ? prefs.custom : '' });
    hex.addEventListener('input', () => { let v = hex.value.trim().toLowerCase(); if (v && v[0] !== '#') v = '#' + v; if (/^#[0-9a-f]{6}$/.test(v)) { prefs.custom = v; setPref('accent', 'custom'); again(); } });
    box.append(hex); return box;
  };
  card('palette', 'Appearance',
    setRow('sun', 'Theme', 'System follows your desktop. Black is for OLED screens.', viewSwitch([['system', 'System'], ['light', 'Light'], ['dark', 'Dark'], ['black', 'Black']], prefs.mode, (v) => setPref('mode', v)), true),
    setRow('palette', 'Accent', 'Pick one, or type a colour code.', swatches(), true),
    setRow('zoom', 'Display size', 'Makes everything larger.', viewSwitch([[1, '100%'], [1.1, '110%'], [1.25, '125%'], [1.5, '150%']], prefs.zoom, (v) => setPref('zoom', v)), true),
    toggleRow('minimize', 'Reduce motion', 'Turns off all animation and transitions.', prefs.calm, (v) => setPref('calm', v)),
    toggleRow('sparkle', 'Background moves with the music', 'In the full screen player.', nvMotion, (v) => nvSetMotion(v)),
    toggleRow('frame', 'System title bar', cfg.systemFrame === cfg.frameNow ? 'Use your desktop’s own window header.' : 'Takes effect after a restart.', cfg.systemFrame, async (v) => { cfg.systemFrame = v; await api.cfgSet({ systemFrame: v }); again(); }),
    cfg.systemFrame === cfg.frameNow ? null : h('div', { class: 'opt' }, h('div', { class: 'opt-ic' }, icon('sync', 17)), h('div', { class: 'opt-t' }, 'Music has to restart for the new title bar.'), h('button', { class: 'ghost', onclick: () => api.restart() }, 'Restart now')));

  card('music', 'Playback',
    toggleRow('clock', 'Pick up where you left off', 'Brings back the queue and the spot in the song when Music opens.', prefs.resume, (v) => { setPref('resume', v); saveQueue(); }),
    setRow('speed', 'Speed for podcasts and audiobooks', 'Music always plays at normal speed.', dropdown([.8, 1, 1.1, 1.25, 1.5, 1.75, 2].map((v) => [v, v === 1 ? 'Normal' : v + ' ×']), prefs.speed, (v) => { setPref('speed', v); applySpeed(); })),
    setRow('sliders', 'Equalizer', eq.on ? `On, preset ${eq.preset}` : 'Off', h('button', { class: 'ghost', onclick: (e) => { e.stopPropagation(); if ($('eq-panel').hidden) $('eq-btn').click(); } }, 'Open equalizer')));

  card('folder', 'Library',
    setRow('folder', 'Music folder', lib.root || 'No folder selected', h('button', { class: 'ghost', onclick: choose }, 'Change folder')),
    lib.root ? setRow('mic', 'Podcasts folder', `Everything inside counts as a podcast. ${n(podcasts(), 'episode', 'episodes')} right now.`, folderField(lib.podcastFolder, 'Podcasts', 'podcastFolder'), true) : null,
    lib.root ? setRow('book', 'Audiobooks folder', `Everything inside counts as an audiobook. ${n(audiobooks(), 'file', 'files')} right now.`, folderField(lib.audiobookFolder, 'Audiobooks', 'audiobookFolder'), true) : null,
    lib.root ? setRow('image', 'Size of new covers', 'Longest side. Covers already in your files stay as they are.', viewSwitch([[600, '600 px'], [1000, '1000 px'], [1400, '1400 px']], lib.coverMax, async (v) => { await api.cfgSet({ coverMax: v }); lib.coverMax = v; }), true) : null,
    setRow('swap', 'Suggest for the replace list', 'Music files longer than this, usually whole albums in one file.', dropdown([10, 15, 20, 30, 45].map((v) => [v, v + ' minutes']), prefs.longMin, (v) => setPref('longMin', v))));

  const gone = (lib.todo && lib.todo.dismissed) || [];
  card('sparkle', 'Fix-ups', ...Object.entries(TODO_TYPES).map(([k, [ic, label]]) => toggleRow(ic, label, { cover: 'Albums, books and shows without a cover', artistpic: 'Artists without a picture', name: 'Files without album or artist', clean: 'Underscores, file endings and other leftovers', numbers: 'Albums without track numbers', year: 'Albums without a year', genre: 'Albums without a genre' }[k], prefs.fix[k] !== false, (v) => { setPref('fix', { ...prefs.fix, [k]: v }); todos = null; paintTodoCount(); })),
    gone.length ? setRow('clock', 'Cards marked “Not needed”', `${n(gone, 'card is', 'cards are')} hidden.`, h('button', { class: 'ghost', onclick: () => { lib.todo.dismissed = []; api.saveTodo(lib.todo); todos = null; paintTodoCount(); again(); toast('The hidden cards are back in Fix-ups'); } }, 'Show again')) : null);

  card('device', 'Devices',
    toggleRow('bell', 'Full screen notice', 'When a player is plugged in. Off shows a short message instead.', prefs.notify, (v) => setPref('notify', v)),
    setRow('sync', 'Sync options', 'Covers, played episodes and playlist format are on the sync page.', h('button', { class: 'ghost', onclick: () => goRoot('device') }, 'Open sync page')));

  card('storage', 'Storage', setRow('image', 'Cover previews', `${mb(cfg.cacheBytes)} on this computer. They come back as you browse.`, h('button', { class: 'ghost', onclick: async () => { cfg.cacheBytes = await api.clearCache(); again(); toast('Cover previews cleared'); } }, 'Clear previews')));

  const keys = [['Play or pause', 'Space'], ['Search', 'Ctrl', 'F'], ['Settings', 'Ctrl', ','], ['Select all', 'Ctrl', 'A'], ['Play selection', 'Enter'], ['Close what is open', 'Esc'], ['Fix-ups: later', '←'], ['Fix-ups: save', 'Enter'], ['Fix-ups: not needed', 'Del'], ['Paste a cover', 'Ctrl', 'V']];
  card('text', 'Keyboard', h('div', { class: 'keys' }, keys.map(([what, ...k]) => h('div', {}, h('span', {}, what), k.map((x) => h('kbd', {}, x))))));
  card('download', 'Updates',
    h('div', { class: 'opt' }, h('div', { class: 'opt-ic' }, icon('download', 17)), h('div', { class: 'opt-t' }, h('div', {}, `Music ${cfg.version}`), h('div', { class: 's', id: 'update-line' })), h('button', { class: 'ghost', id: 'update-btn' })),
    toggleRow('sync', 'Update automatically', 'Downloads new versions in the background and installs them when you close Music.', update.auto !== false, (v) => { update.auto = v; api.cfgSet({ autoUpdate: v }); if (v) api.updateCheck(); }),
    setRow('book', 'Open source', 'Source code, all versions and a place to report problems.', h('button', { class: 'ghost', onclick: () => api.sourcePage() }, 'Open GitHub')));
  c.replaceChildren(root); c.scrollTop = keep; paintUpdate();
}
