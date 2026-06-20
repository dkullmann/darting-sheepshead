// ---------------------------------------------------------------------------
// Client for two-player Sheepshead.
// ---------------------------------------------------------------------------

const SUIT_SYMBOL = { C: '♣', S: '♠', H: '♥', D: '♦' };
const RED_SUITS = new Set(['H', 'D']);
const TRUMP_SET = new Set([
  'QC', 'QS', 'QH', 'QD', 'JC', 'JS', 'JH', 'JD',
  'AD', 'TD', 'KD', '9D', '8D', '7D',
]);

const $ = (id) => document.getElementById(id);
const rankLabel = (r) => (r === 'T' ? '10' : r);
const isTrump = (card) => TRUMP_SET.has(card);

// ---- Local session ---------------------------------------------------------
const SESSION_KEY = 'sheepshead.session';
const NAME_KEY = 'sheepshead.name';

function loadSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY)) || {};
  } catch {
    return {};
  }
}
function saveSession(s) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(s));
}

const app = {
  ws: null,
  playerId: null,
  gameId: null,
  you: null,
  state: null,
  // Action to perform once the socket is open: 'resume' | 'create' | 'join' | null
  pending: null,
  pendingName: null,
  reconnectTimer: null,
};

// ---- Views -----------------------------------------------------------------
function showView(id) {
  for (const v of document.querySelectorAll('.view')) v.classList.add('hidden');
  $(id).classList.remove('hidden');
}

// ---- WebSocket -------------------------------------------------------------
function wsUrl() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/ws`;
}

function connect() {
  app.ws = new WebSocket(wsUrl());

  app.ws.onopen = () => {
    hideToast();
    if (app.pending === 'create') {
      app.ws.send(JSON.stringify({ type: 'create', name: app.pendingName }));
    } else if (app.pending === 'join') {
      app.ws.send(JSON.stringify({ type: 'join', gameId: app.gameId, name: app.pendingName }));
    } else if (app.pending === 'resume') {
      app.ws.send(JSON.stringify({ type: 'join', gameId: app.gameId, playerId: app.playerId }));
    }
    app.pending = null;
  };

  app.ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    handleServer(msg);
  };

  app.ws.onclose = () => {
    // Only attempt to resume if we belong to a game.
    if (app.playerId && app.gameId) {
      showToast('Reconnecting…');
      app.pending = 'resume';
      clearTimeout(app.reconnectTimer);
      app.reconnectTimer = setTimeout(connect, 1500);
    }
  };

  app.ws.onerror = () => app.ws.close();
}

function send(msg) {
  if (app.ws && app.ws.readyState === WebSocket.OPEN) {
    app.ws.send(JSON.stringify(msg));
  }
}

// ---- Server messages -------------------------------------------------------
function handleServer(msg) {
  switch (msg.type) {
    case 'created':
    case 'joined':
      app.playerId = msg.playerId;
      app.gameId = msg.gameId;
      app.you = msg.seat;
      saveSession({ gameId: app.gameId, playerId: app.playerId });
      break;
    case 'state':
      app.state = msg;
      render(msg);
      break;
    case 'error':
      onError(msg);
      break;
  }
}

function onError(msg) {
  if (msg.code === 'not_found') {
    // Stale session/link — clear it and let the player start fresh.
    saveSession({});
    app.playerId = null;
    app.gameId = null;
    showJoinError('That game no longer exists. Create a new one below.');
    setTimeout(() => startFresh(true), 1800);
    return;
  }
  if (msg.code === 'full') {
    showJoinError('This game already has two players.');
    return;
  }
  // Generic (e.g. illegal move) — flash a toast.
  showToast(msg.message || 'Something went wrong');
  setTimeout(hideToast, 2000);
}

// ---- Rendering -------------------------------------------------------------
function render(s) {
  if (s.phase === 'waiting' && s.you === 0) {
    renderLobby(s);
    return;
  }
  if (s.phase === 'waiting') {
    // Joined but somehow waiting (opponent left) — show board skeleton.
    showView('view-game');
  }
  renderGame(s);
}

function renderLobby(s) {
  showView('view-lobby');
  const link = `${location.origin}/?game=${s.gameId}`;
  $('share-link').value = link;
}

function cardEl(card, { small = false } = {}) {
  const el = document.createElement('div');
  const suit = card[1];
  el.className = `card ${small ? 'small ' : ''}${RED_SUITS.has(suit) ? 'red' : 'black'}`;
  if (isTrump(card)) el.classList.add('trump');
  el.dataset.card = card;
  const sym = SUIT_SYMBOL[suit];
  const r = rankLabel(card[0]);
  el.innerHTML = `
    <span class="corner tl">${r}<span>${sym}</span></span>
    <span class="pip">${sym}</span>
    <span class="corner br">${r}<span>${sym}</span></span>
    ${isTrump(card) ? '<span class="trump-mark">★</span>' : ''}`;
  return el;
}

function backEl() {
  const el = document.createElement('div');
  el.className = 'card-back';
  return el;
}

function renderGame(s) {
  showView('view-game');

  // Scoreboard / names
  $('me-name').textContent = s.yourName || 'You';
  $('opp-name').textContent = s.opponentName || 'Opponent';
  $('me-tag-name').textContent = s.yourName || 'You';
  $('opp-tag-name').textContent = s.opponentName || 'Opponent';
  $('me-score').textContent = s.matchScores.you;
  $('opp-score').textContent = s.matchScores.opponent;
  $('hand-label').textContent = `Hand ${s.handNumber}`;

  // Opponent presence + stats
  const dot = $('opp-dot');
  dot.className = 'conn-dot ' + (s.opponentConnected ? 'online' : 'offline');
  $('opp-stats').textContent = `${s.opponentPoints ?? 0} pts · ${s.opponentTricks ?? 0} tricks`;
  $('me-stats').textContent = `${s.yourPoints ?? 0} pts · ${s.yourTricks ?? 0} tricks`;

  // Opponent hand (backs)
  const oppHand = $('opp-hand');
  oppHand.innerHTML = '';
  for (let i = 0; i < (s.opponentHandCount || 0); i++) oppHand.appendChild(backEl());

  renderTrick(s);
  renderMyHand(s);
  renderResult(s);
}

function seatName(s, seat) {
  return seat === s.you ? (s.yourName || 'You') : (s.opponentName || 'Opponent');
}

function renderTrick(s) {
  const trickEl = $('trick');
  const note = $('trick-note');
  const banner = $('turn-banner');
  trickEl.innerHTML = '';

  const plays = (s.currentTrick && s.currentTrick.length) ? s.currentTrick : null;

  if (plays) {
    for (const p of plays) {
      const slot = document.createElement('div');
      slot.className = 'trick-slot';
      const who = document.createElement('span');
      who.className = 'who';
      who.textContent = p.seat === s.you ? 'You' : seatName(s, p.seat);
      slot.appendChild(cardEl(p.card));
      slot.appendChild(who);
      trickEl.appendChild(slot);
    }
    note.textContent = '';
  } else if (s.lastTrick) {
    // Show the trick that just finished, faded, so both cards stay visible.
    for (const p of s.lastTrick.plays) {
      const slot = document.createElement('div');
      slot.className = 'trick-slot';
      slot.style.opacity = '0.55';
      const who = document.createElement('span');
      who.className = 'who';
      who.textContent = p.seat === s.you ? 'You' : seatName(s, p.seat);
      slot.appendChild(cardEl(p.card));
      slot.appendChild(who);
      trickEl.appendChild(slot);
    }
    const winner = s.lastTrick.winner;
    note.textContent = `Trick won by ${winner === s.you ? 'you' : seatName(s, winner)}`;
  } else {
    note.textContent = 'New hand — play the first card.';
  }

  // Turn banner
  if (s.phase === 'handover') {
    banner.textContent = '';
    banner.className = 'turn-banner';
  } else if (s.yourTurn) {
    banner.textContent = s.currentTrick && s.currentTrick.length
      ? 'Your turn — respond to the led card'
      : 'Your turn — lead a card';
    banner.className = 'turn-banner you';
  } else {
    banner.textContent = `Waiting for ${seatName(s, 1 - s.you)}…`;
    banner.className = 'turn-banner';
  }
}

function renderMyHand(s) {
  const handEl = $('my-hand');
  handEl.innerHTML = '';
  const legal = new Set(s.legal || []);
  for (const card of s.yourHand || []) {
    const el = cardEl(card);
    if (s.yourTurn && legal.has(card)) {
      el.classList.add('playable');
      el.addEventListener('click', () => send({ type: 'play', card }));
    } else if (s.yourTurn) {
      el.classList.add('disabled');
    }
    handEl.appendChild(el);
  }
}

function renderResult(s) {
  const overlay = $('result-overlay');
  if (s.phase === 'handover' && s.result) {
    const title = $('result-title');
    const detail = $('result-detail');
    const r = s.result;
    if (r.outcome === 'win') {
      title.textContent = 'You win the hand! 🎉';
      title.className = 'win';
    } else if (r.outcome === 'loss') {
      title.textContent = 'You lost the hand';
      title.className = 'loss';
    } else {
      title.textContent = "It's a tie";
      title.className = '';
    }
    detail.textContent = `You ${r.yourPoints} · ${r.opponentPoints} ${s.opponentName || 'Opponent'}`;
    $('rematch-wait').classList.add('hidden');
    $('rematch-btn').classList.remove('hidden');
    overlay.classList.remove('hidden');
  } else {
    overlay.classList.add('hidden');
  }
}

// ---- Toast / errors --------------------------------------------------------
function showToast(text) {
  const t = $('conn-toast');
  t.textContent = text;
  t.classList.remove('hidden');
}
function hideToast() {
  $('conn-toast').classList.add('hidden');
}
function showJoinError(text) {
  const e = $('join-error');
  e.textContent = text;
  e.classList.remove('hidden');
}
function showLandingError(text) {
  const e = $('landing-error');
  e.textContent = text;
  e.classList.remove('hidden');
}

// ---- UI wiring -------------------------------------------------------------
function startFresh(forceLanding = false) {
  const params = new URLSearchParams(location.search);
  const joinId = params.get('game');
  const savedName = localStorage.getItem(NAME_KEY) || '';

  if (joinId && !forceLanding) {
    $('join-code').textContent = joinId;
    $('join-name').value = savedName;
    app.gameId = joinId.toUpperCase();
    showView('view-join');
  } else {
    $('create-name').value = savedName;
    showView('view-landing');
  }
}

function init() {
  // Wire buttons.
  $('create-btn').addEventListener('click', () => {
    const name = $('create-name').value.trim() || 'Player 1';
    localStorage.setItem(NAME_KEY, name);
    app.pendingName = name;
    app.pending = 'create';
    if (app.ws && app.ws.readyState === WebSocket.OPEN) {
      send({ type: 'create', name });
      app.pending = null;
    } else {
      connect();
    }
  });

  $('join-btn').addEventListener('click', () => {
    const name = $('join-name').value.trim() || 'Player 2';
    localStorage.setItem(NAME_KEY, name);
    app.pendingName = name;
    app.pending = 'join';
    if (app.ws && app.ws.readyState === WebSocket.OPEN) {
      send({ type: 'join', gameId: app.gameId, name });
      app.pending = null;
    } else {
      connect();
    }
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

  $('rematch-btn').addEventListener('click', () => {
    send({ type: 'rematch' });
    $('rematch-btn').classList.add('hidden');
    $('rematch-wait').classList.remove('hidden');
  });

  $('rules-toggle').addEventListener('click', () => $('rules-panel').classList.remove('hidden'));
  $('rules-close').addEventListener('click', () => $('rules-panel').classList.add('hidden'));

  // Decide initial flow: resume an in-progress game if our saved session
  // matches the link (or we have any saved session and no link).
  const params = new URLSearchParams(location.search);
  const joinId = params.get('game');
  const session = loadSession();

  if (session.gameId && session.playerId && (!joinId || joinId.toUpperCase() === session.gameId)) {
    app.gameId = session.gameId;
    app.playerId = session.playerId;
    app.pending = 'resume';
    connect();
    showToast('Connecting…');
  } else {
    startFresh();
  }
}

init();
