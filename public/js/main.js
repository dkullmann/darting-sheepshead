// Application entry point: wires the connection, rendering, and UI together.

import { createConnection, loadSession, clearSession, NAME_KEY } from './net.js';
import * as ui from './ui.js';
import { renderGame, seatLabel } from './render.js';
import { getPref } from './settings.js';
import { sound } from './sound.js';

const app = {
  you: null,
  role: null,
  state: null,
  prev: null,
  pendingJoinId: null,
  armedCard: null,
  awaitingState: false, // true between sending a play and the next state
};

let net;

// ---- Turn alert (title flash + favicon) -----------------------------------
const ORIG_TITLE = '🐑 Sheepshead';
let flashTimer = null;
function setFavicon(alert) {
  const emoji = alert ? '🔔' : '🐑';
  $('favicon').href = `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>${emoji}</text></svg>`;
}
function startFlash() {
  if (flashTimer) return;
  let on = false;
  flashTimer = setInterval(() => {
    document.title = (on = !on) ? '🔔 Your turn!' : ORIG_TITLE;
  }, 800);
  setFavicon(true);
}
function stopFlash() {
  if (flashTimer) {
    clearInterval(flashTimer);
    flashTimer = null;
  }
  document.title = ORIG_TITLE;
  setFavicon(false);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    stopFlash();
    if (net) net.ensureConnected(); // re-sync if the socket died while hidden
  }
});

const $ = (id) => document.getElementById(id);

// ---- Play handling (with optional confirm-to-play) ------------------------
function clearArmed() {
  app.armedCard = null;
  for (const el of document.querySelectorAll('.card.armed')) el.classList.remove('armed');
}
function handlePlay(card, el) {
  if (getPref('confirmPlay')) {
    if (app.armedCard === card) {
      clearArmed();
      doPlay(card);
    } else {
      clearArmed();
      app.armedCard = card;
      el.classList.add('armed');
    }
    return;
  }
  doPlay(card);
}
function doPlay(card) {
  if (app.awaitingState) return; // ignore a second click before the turn updates
  app.awaitingState = true;
  $('my-hand').classList.add('busy');
  sound.play();
  net.send({ type: 'play', card });
}

// ---- Transitions: sound + screen-reader announcements ---------------------
function announceTransitions(prev, s) {
  if (!s.hand) return;
  const you = s.you;
  const isPlayer = s.role === 'player';

  // A trick just completed (history grew).
  const prevHist = prev?.hand?.history?.length ?? 0;
  if (s.hand.history.length > prevHist && s.hand.lastTrick) {
    const w = s.hand.lastTrick.winner;
    if (isPlayer) {
      if (w === you) sound.trickWin();
      else sound.trickLose();
    }
    ui.announce(`Trick won by ${w === you ? 'you' : seatLabel(s, w, you ?? 0)}.`);
  }

  // It just became your turn.
  const becameTurn = isPlayer && s.hand.yourTurn && !(prev?.hand?.yourTurn);
  if (becameTurn && s.phase === 'playing') {
    ui.announce('Your turn.');
    if (document.hidden && getPref('turnAlert')) {
      sound.yourTurn();
      startFlash();
    }
  }

  // Hand / match ended.
  const ended = (s.phase === 'handover' || s.phase === 'matchover') &&
    prev?.phase !== 'handover' && prev?.phase !== 'matchover';
  if (ended && isPlayer && s.result) {
    stopFlash();
    if (s.result.winner === you) sound.win();
    else if (s.result.winner !== 'tie') sound.lose();
    ui.announce(s.result.winner === you ? 'You won the hand.' : 'Hand over.');
  }
}

// ---- State handling --------------------------------------------------------
function handleState(s) {
  app.you = s.you;
  app.role = s.role;
  app.awaitingState = false;
  $('my-hand').classList.remove('busy');

  if (s.phase === 'waiting' && s.role === 'player') {
    ui.showLobby(`${location.origin}/?game=${s.gameId}`);
  } else {
    ui.showView('view-game');
    renderGame(s, { onPlay: handlePlay, onSkip: () => net.send({ type: 'skipTrick' }) });
  }

  announceTransitions(app.prev, s);
  app.prev = s;
  app.state = s;
}

function handleError(msg) {
  // A rejected action won't trigger a new state, so re-enable input here.
  app.awaitingState = false;
  $('my-hand').classList.remove('busy');

  if (msg.code === 'not_found') {
    clearSession();
    ui.toast('That game no longer exists.');
    setTimeout(() => {
      history.replaceState(null, '', '/');
      location.reload();
    }, 1600);
    return;
  }
  if (msg.code === 'full') {
    ui.toast('That game is full — joining as a spectator.');
    return;
  }
  if (msg.code === 'server_full') {
    ui.toast('Server is at capacity, please try again later.');
    return;
  }
  // Benign races (e.g. a click that lands just after the turn passed).
  if (msg.message === 'Not your turn' || msg.message === 'Illegal card') return;
  ui.toast(msg.message || 'Something went wrong');
  setTimeout(ui.clearToast, 2200);
}

function onMessage(msg) {
  switch (msg.type) {
    case 'created':
    case 'joined':
      app.you = msg.seat;
      app.role = msg.role;
      history.replaceState(null, '', `/?game=${msg.gameId}`);
      break;
    case 'state':
      handleState(msg);
      break;
    case 'chat':
      ui.setChatHistory(msg.messages);
      break;
    case 'chatAppend':
      ui.appendChat(msg.message);
      break;
    case 'error':
      handleError(msg);
      break;
  }
}

function onStatus(status) {
  if (status === 'open') ui.clearToast();
  else if (status === 'reconnecting') ui.toast('Reconnecting…');
}

// ---- Turn-timer ticker -----------------------------------------------------
setInterval(() => {
  const s = app.state;
  const el = $('turn-timer');
  if (!s || !s.hand || s.phase !== 'playing' || !s.hand.turnDeadline) {
    el.classList.add('hidden');
    return;
  }
  const remaining = Math.max(0, Math.round((s.hand.turnDeadline - Date.now()) / 1000));
  el.textContent = `⏱ ${remaining}s`;
  el.classList.toggle('warn', remaining <= 10);
  el.classList.remove('hidden');
}, 250);

// ---- Boot ------------------------------------------------------------------
function boot() {
  net = createConnection({ onMessage, onStatus });

  ui.init({
    onCreate(name, config) {
      localStorage.setItem(NAME_KEY, name);
      net.start({ type: 'create', name, config });
      ui.toast('Creating game…');
    },
    onJoin(name) {
      localStorage.setItem(NAME_KEY, name);
      net.start({ type: 'join', gameId: app.pendingJoinId, name });
      ui.toast('Joining…');
    },
    onPlayAgain() {
      net.send({ type: 'rematch' });
      $('rematch-btn').classList.add('hidden');
      $('rematch-wait').classList.remove('hidden');
    },
    onLeave() {
      net.send({ type: 'leave' });
      resetToLanding();
    },
    onNewGame() {
      net.send({ type: 'leave' });
      resetToLanding();
    },
    onSendChat(text) {
      net.send({ type: 'chat', text });
    },
    onSettingsChange() {
      if (app.state) handleState(app.state);
    },
  });

  // Cross-device "move device" link.
  $('device-btn').addEventListener('click', async () => {
    const id = net.getIdentity();
    if (!id.gameId || !id.playerId) return;
    const link = `${location.origin}/?game=${id.gameId}&seat=${id.playerId}`;
    try {
      await navigator.clipboard.writeText(link);
      ui.toast('Resume link copied — open it on your other device');
      setTimeout(ui.clearToast, 2500);
    } catch {
      ui.toast(link);
    }
  });

  routeInitial();
}

function resetToLanding() {
  net.reset();
  stopFlash();
  app.you = app.role = app.state = app.prev = null;
  history.replaceState(null, '', '/');
  ui.showLanding(localStorage.getItem(NAME_KEY) || '');
}

function routeInitial() {
  const params = new URLSearchParams(location.search);
  const joinId = params.get('game');
  const seatToken = params.get('seat');
  const session = loadSession();
  const savedName = localStorage.getItem(NAME_KEY) || '';

  if (seatToken && joinId) {
    net.start({ type: 'join', gameId: joinId.toUpperCase(), playerId: seatToken });
    ui.toast('Connecting…');
  } else if (session.gameId && session.playerId && (!joinId || joinId.toUpperCase() === session.gameId)) {
    net.start({ type: 'join', gameId: session.gameId, playerId: session.playerId });
    ui.toast('Connecting…');
  } else if (joinId) {
    app.pendingJoinId = joinId.toUpperCase();
    ui.showJoin(joinId.toUpperCase(), '', savedName);
  } else {
    ui.showLanding(savedName);
  }
}

boot();
