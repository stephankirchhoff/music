'use strict';
/* Updates from the GitHub releases of this project.
   A new version is downloaded in the background, checked against its checksum and put in place when Music closes.
   Only the AppImage can replace itself. Any other copy (npm start, a distribution package) just links to the releases. */
const { app } = require('electron');

const PAGE = 'https://github.com/stephankirchhoff/music/releases';
const EVERY = 6 * 60 * 60 * 1000, FIRST = 15 * 1000;

module.exports = function createUpdater({ send, isAuto }) {
  const supported = app.isPackaged && !!process.env.APPIMAGE;
  // off: this copy cannot update itself. idle, checking, none, loading, ready, error
  const state = { status: supported ? 'idle' : 'off', version: null, percent: 0, notes: '', error: '', page: PAGE };
  const set = (patch) => { Object.assign(state, patch); send({ ...state }); };
  let updater = null, timer = null;

  function load() {
    if (updater || !supported) return updater;
    ({ autoUpdater: updater } = require('electron-updater'));
    updater.logger = null;
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = true;
    if (process.env.MUSIC_UPDATE_URL) updater.setFeedURL({ provider: 'generic', url: process.env.MUSIC_UPDATE_URL });   // development aid
    updater.on('checking-for-update', () => set({ status: 'checking', error: '' }));
    updater.on('update-not-available', () => set({ status: 'none' }));
    updater.on('update-available', (i) => set({ status: 'loading', version: i.version, percent: 0, notes: plain(i.releaseNotes) }));
    updater.on('download-progress', (p) => { const n = Math.floor(p.percent); if (n !== state.percent) set({ status: 'loading', percent: n }); });
    updater.on('update-downloaded', (i) => set({ status: 'ready', version: i.version, percent: 100, notes: plain(i.releaseNotes) || state.notes }));
    updater.on('error', (e) => set({ status: 'error', error: reason(e) }));
    return updater;
  }
  const plain = (n) => (typeof n === 'string' ? n : '').replace(/<[^>]*>/g, '').replace(/\*\*|`/g, '').slice(0, 6000).trim();
  function reason(e) {
    const t = String((e && (e.code || e.message)) || e);
    if (/net::|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|INTERNET/i.test(t)) return 'No connection to GitHub.';
    if (/404|LATEST_VERSION_NOT_FOUND|CHANNEL_FILE/i.test(t)) return 'No release found on GitHub.';
    if (/sha512|checksum/i.test(t)) return 'The download was damaged and has been thrown away.';
    if (/EACCES|EPERM|EROFS/i.test(t)) return 'No permission to replace the app file.';
    if (/ENOSPC/i.test(t)) return 'Not enough free space.';
    return 'Something went wrong.';
  }
  async function check() {
    if (!supported || ['checking', 'loading', 'ready'].includes(state.status)) return { ...state };
    try { await load().checkForUpdates(); } catch (e) { set({ status: 'error', error: reason(e) }); }
    return { ...state };
  }
  function start() {
    if (!supported) return;
    const tick = () => { if (isAuto()) check(); };
    setTimeout(tick, +process.env.MUSIC_UPDATE_DELAY || FIRST);
    timer = setInterval(tick, EVERY); timer.unref();
  }
  return { start, check, state: () => ({ ...state }), ready: () => state.status === 'ready' };
};
