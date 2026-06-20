// Tiny WebAudio sound effects — no asset files. Respects the sound preference.

import { getPref } from './settings.js';

let ctx = null;

function audio() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) ctx = new AC();
  }
  return ctx;
}

function tone(freq, durationMs, { type = 'sine', gain = 0.06, delayMs = 0 } = {}) {
  if (!getPref('sound')) return;
  const ac = audio();
  if (!ac) return;
  if (ac.state === 'suspended') ac.resume();
  const start = ac.currentTime + delayMs / 1000;
  const osc = ac.createOscillator();
  const g = ac.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  g.gain.setValueAtTime(0, start);
  g.gain.linearRampToValueAtTime(gain, start + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, start + durationMs / 1000);
  osc.connect(g).connect(ac.destination);
  osc.start(start);
  osc.stop(start + durationMs / 1000 + 0.02);
}

export const sound = {
  play: () => tone(420, 90, { type: 'triangle' }),
  trickWin: () => {
    tone(523, 110, { type: 'sine' });
    tone(784, 140, { type: 'sine', delayMs: 90 });
  },
  trickLose: () => tone(300, 130, { type: 'sine', gain: 0.05 }),
  yourTurn: () => tone(660, 120, { type: 'square', gain: 0.05 }),
  win: () => {
    [523, 659, 784, 1047].forEach((f, i) => tone(f, 180, { delayMs: i * 110 }));
  },
  lose: () => {
    [392, 330, 262].forEach((f, i) => tone(f, 220, { delayMs: i * 120, gain: 0.05 }));
  },
};
