'use strict';
/* Settings of this window, applied before the first paint so nothing flashes.
   Light, Dark or Black and an accent colour. The colours themselves are in theme.css. */
const PREF_DEFAULTS = { mode: 'system', accent: 'indigo', custom: '#4353e0', zoom: 1, calm: false, resume: true, speed: 1, notify: true, longMin: 20, fix: {} };
const ACCENTS = { indigo: ['Indigo', '#4353e0'], blue: ['Blue', '#2f6fed'], teal: ['Teal', '#0f8f8c'], green: ['Green', '#1f9d63'], amber: ['Amber', '#c77a12'], orange: ['Orange', '#de6a1f'], red: ['Red', '#d9453f'], pink: ['Pink', '#d6448f'], violet: ['Violet', '#8a63e6'], graphite: ['Graphite', '#4a505a'] };
let prefs = { ...PREF_DEFAULTS };
try { prefs = { ...PREF_DEFAULTS, ...JSON.parse(localStorage.getItem('settings') || '{}') }; } catch {}
if (!prefs.fix || typeof prefs.fix !== 'object') prefs.fix = {};
for (const [k, ok] of Object.entries({   // anything damaged goes back to its default
  mode: (v) => ['system', 'light', 'dark', 'black'].includes(v), accent: (v) => v === 'custom' || Object.hasOwn(ACCENTS, v),
  custom: (v) => /^#[0-9a-f]{6}$/.test(v), zoom: (v) => v >= 1 && v <= 1.5, speed: (v) => v >= 0.5 && v <= 4, longMin: (v) => v > 0 })) if (!ok(prefs[k])) prefs[k] = PREF_DEFAULTS[k];

const prefWatch = [];
const onPrefs = (fn) => prefWatch.push(fn);
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');

/* accent tones: darkened until it reads on white, lightened until it reads on dark */
const hexRgb = (x) => [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16));
const rgbHex = (c) => '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
function toneFor(hex, on, target, toward) {
  const base = hexRgb(hex), bg = hexRgb(on);
  for (let k = 0; k <= 1; k += 0.02) { const c = hexRgb(rgbHex(base.map((v) => v + (toward - v) * k))); if (contrast(c, bg) >= target) return rgbHex(c); }
  return rgbHex([toward, toward, toward]);
}
function accentTones() {
  const hex = prefs.accent === 'custom' ? prefs.custom : (ACCENTS[prefs.accent] || ACCENTS.indigo)[1];
  if (hex === '#4353e0') return ['#4353e0', '#8a97ff'];
  return [toneFor(hex, '#ffffff', 3.6, 0), toneFor(hex, '#17181b', 6, 255)];
}
function applyTheme() {
  const el = document.documentElement;
  const mode = prefs.mode === 'system' ? (systemDark.matches ? 'dark' : 'light') : prefs.mode;
  el.dataset.mode = mode; el.dataset.motion = prefs.calm ? 'off' : 'on';
  const [l, d] = accentTones(); el.style.setProperty('--acc-l', l); el.style.setProperty('--acc-d', d);
  window.bridge.setZoom(prefs.zoom);
  return { light: '#ffffff', dark: '#17181b', black: '#000000' }[mode];
}
function setPref(key, value) {
  prefs[key] = value;
  try { localStorage.setItem('settings', JSON.stringify(prefs)); } catch {}
  const look = ['mode', 'accent', 'custom', 'zoom', 'calm'].includes(key);
  if (look) { const bg = applyTheme(); if (key === 'mode') window.bridge.cfgSet({ bg }); }
  for (const fn of prefWatch) fn(look ? 'look' : key);
}
applyTheme();
systemDark.addEventListener('change', () => { applyTheme(); for (const fn of prefWatch) fn('look'); });
