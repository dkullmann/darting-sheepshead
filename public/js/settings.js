// Persisted client preferences.

const KEY = 'sheepshead.prefs';
const DEFAULTS = {
  sound: true,
  turnAlert: true,
  confirmPlay: false,
  reducedMotion: false,
  cardBack: 'blue',
};

let prefs = load();
const listeners = new Set();

function load() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY)) };
  } catch {
    return { ...DEFAULTS };
  }
}

export function getPrefs() {
  return { ...prefs };
}

export function getPref(key) {
  return prefs[key];
}

export function setPref(key, value) {
  prefs = { ...prefs, [key]: value };
  localStorage.setItem(KEY, JSON.stringify(prefs));
  applyMotion();
  for (const cb of listeners) cb(prefs);
}

export function onPrefsChange(cb) {
  listeners.add(cb);
}

export function applyMotion() {
  const reduce = prefs.reducedMotion ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.documentElement.classList.toggle('reduced-motion', reduce);
}
