// View switching, panels, share/QR, chat and settings wiring.

import { qrSvg } from './qr.js';
import { getPrefs, setPref, applyMotion } from './settings.js';

const $ = (id) => document.getElementById(id);
const EMOTES = ['👍', '😂', '😮', '🐑', 'gg', 'nice!'];

export function showView(id) {
  for (const v of document.querySelectorAll('.view')) v.classList.add('hidden');
  $(id).classList.remove('hidden');
}

export function toast(text) {
  const t = $('conn-toast');
  t.textContent = text;
  t.classList.remove('hidden');
}
export function clearToast() {
  $('conn-toast').classList.add('hidden');
}

export function announce(text) {
  $('sr-live').textContent = text;
}

export function showLanding(name) {
  $('create-name').value = name || '';
  showView('view-landing');
}

export function showJoin(code, settingsSummary, name) {
  $('join-code').textContent = code;
  $('join-settings').textContent = settingsSummary || '';
  $('join-name').value = name || '';
  showView('view-join');
}

export function showLobby(link) {
  $('share-link').value = link;
  try {
    $('qr-box').innerHTML = qrSvg(link, { size: 180 });
  } catch {
    $('qr-box').textContent = '';
  }
  if (navigator.share) $('share-btn').classList.remove('hidden');
  showView('view-lobby');
}

export function readCreateConfig() {
  return {
    mode: document.querySelector('input[name="mode"]:checked')?.value || 'classic',
    matchTarget: Number($('opt-target').value) || 5,
    turnTimer: Number($('opt-timer').value) || 0,
    scoringSchneider: $('opt-schneider').checked,
    scoringSchwarz: $('opt-schwarz').checked,
    lastTrickBonus: $('opt-lasttrick').checked,
  };
}

export function describeConfig(cfg) {
  if (!cfg) return '';
  const bits = [cfg.mode === 'draw' ? 'Draw mode' : 'Classic'];
  bits.push(`first to ${cfg.matchTarget}`);
  if (cfg.turnTimer) bits.push(`${cfg.turnTimer}s timer`);
  const sc = [];
  if (cfg.scoring?.schneider) sc.push('schneider');
  if (cfg.scoring?.schwarz) sc.push('schwarz');
  if (cfg.scoring?.lastTrick) sc.push('+10 last trick');
  if (sc.length) bits.push(sc.join(', '));
  return bits.join(' · ');
}

// ---- Chat ------------------------------------------------------------------
function chatLine(m) {
  const li = document.createElement('div');
  li.className = 'chat-line' + (m.system ? ' system' : '');
  if (m.system) {
    li.textContent = m.text;
  } else {
    const who = document.createElement('span');
    who.className = 'chat-who';
    who.textContent = `${m.name}: `;
    li.append(who, document.createTextNode(m.text));
  }
  return li;
}

export function setChatHistory(messages) {
  const log = $('chat-log');
  log.innerHTML = '';
  for (const m of messages) log.appendChild(chatLine(m));
  log.scrollTop = log.scrollHeight;
}

export function appendChat(m) {
  const log = $('chat-log');
  log.appendChild(chatLine(m));
  log.scrollTop = log.scrollHeight;
  const chatOpen = !$('side-panel').classList.contains('hidden') && !$('tab-chat').classList.contains('hidden');
  if (!chatOpen) $('chat-toggle').classList.add('badge');
}

function openSide(tab) {
  $('side-panel').classList.remove('hidden');
  for (const b of document.querySelectorAll('.tab')) {
    b.classList.toggle('active', b.dataset.tab === tab);
  }
  $('tab-tricks').classList.toggle('hidden', tab !== 'tricks');
  $('tab-chat').classList.toggle('hidden', tab !== 'chat');
  if (tab === 'chat') $('chat-toggle').classList.remove('badge');
}

// ---- Settings panel --------------------------------------------------------
function syncSettingsInputs() {
  const p = getPrefs();
  $('set-sound').checked = p.sound;
  $('set-turnalert').checked = p.turnAlert;
  $('set-confirm').checked = p.confirmPlay;
  $('set-reduce').checked = p.reducedMotion;
  $('set-cardback').value = p.cardBack;
}

// ---- Wiring ----------------------------------------------------------------
export function init(handlers) {
  applyMotion();
  syncSettingsInputs();

  $('create-btn').addEventListener('click', () => {
    const name = $('create-name').value.trim() || 'Player 1';
    handlers.onCreate(name, readCreateConfig());
  });
  $('join-btn').addEventListener('click', () => {
    const name = $('join-name').value.trim() || 'Player 2';
    handlers.onJoin(name);
  });

  $('copy-btn').addEventListener('click', async () => {
    const link = $('share-link').value;
    try {
      await navigator.clipboard.writeText(link);
      $('copy-btn').textContent = 'Copied!';
      setTimeout(() => ($('copy-btn').textContent = 'Copy'), 1500);
    } catch {
      $('share-link').select();
      document.execCommand('copy');
    }
  });
  $('share-btn').addEventListener('click', () => {
    navigator.share({ title: 'Sheepshead', text: 'Join my game', url: $('share-link').value }).catch(() => {});
  });

  // Result / board actions
  $('rematch-btn').addEventListener('click', handlers.onPlayAgain);
  $('newgame-btn').addEventListener('click', handlers.onNewGame);
  $('leave-btn').addEventListener('click', handlers.onLeave);

  // Side panel
  $('tricks-toggle').addEventListener('click', () => openSide('tricks'));
  $('chat-toggle').addEventListener('click', () => openSide('chat'));
  $('side-close').addEventListener('click', () => $('side-panel').classList.add('hidden'));
  for (const b of document.querySelectorAll('.tab')) {
    b.addEventListener('click', () => openSide(b.dataset.tab));
  }

  // Chat
  $('chat-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('chat-input');
    const text = input.value.trim();
    if (text) handlers.onSendChat(text);
    input.value = '';
  });
  const emoteBar = $('emote-bar');
  for (const e of EMOTES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'emote';
    b.textContent = e;
    b.addEventListener('click', () => handlers.onSendChat(e));
    emoteBar.appendChild(b);
  }

  // Panels
  $('rules-toggle').addEventListener('click', () => $('rules-panel').classList.remove('hidden'));
  $('rules-close').addEventListener('click', () => $('rules-panel').classList.add('hidden'));
  $('settings-toggle').addEventListener('click', () => $('settings-panel').classList.remove('hidden'));
  $('settings-close').addEventListener('click', () => $('settings-panel').classList.add('hidden'));

  // Settings inputs
  const bindCheck = (id, key) =>
    $(id).addEventListener('change', (e) => {
      setPref(key, e.target.checked);
      handlers.onSettingsChange();
    });
  bindCheck('set-sound', 'sound');
  bindCheck('set-turnalert', 'turnAlert');
  bindCheck('set-confirm', 'confirmPlay');
  bindCheck('set-reduce', 'reducedMotion');
  $('set-cardback').addEventListener('change', (e) => {
    setPref('cardBack', e.target.value);
    handlers.onSettingsChange();
  });
}
