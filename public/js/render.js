// Renders seat-indexed game state into the DOM.

import { cardButton, cardFace, cardBack, TRUMP_ORDER } from './cards.js';
import { getPref } from './settings.js';

const $ = (id) => document.getElementById(id);

function seatLabel(s, seat, viewSeat) {
  if (s.role === 'player') return seat === viewSeat ? 'You' : (s.seats[seat].name || 'Opponent');
  return s.seats[seat].name || `Player ${seat + 1}`;
}

export function renderGame(s, { onPlay, onSkip }) {
  const isPlayer = s.role === 'player';
  const viewSeat = s.you === null ? 0 : s.you;
  const topSeat = 1 - viewSeat;
  const me = s.seats[viewSeat];
  const opp = s.seats[topSeat];

  // Scoreboard
  $('me-name').textContent = isPlayer ? (me.name || 'You') : (me.name || 'Player 1');
  $('opp-name').textContent = opp.name || (isPlayer ? 'Opponent' : 'Player 2');
  $('me-score').textContent = s.match.scores[viewSeat];
  $('opp-score').textContent = s.match.scores[topSeat];
  $('hand-label').textContent = `Hand ${s.handNumber || 1}`;
  $('match-label').textContent = `first to ${s.match.target}`;

  // Board actions
  $('spectator-count').textContent = s.spectatorCount ? `👁 ${s.spectatorCount}` : '';
  $('newgame-btn').classList.toggle('hidden', !isPlayer);
  $('leave-btn').classList.toggle('hidden', !isPlayer);

  // Player tags + stats
  $('me-tag-name').textContent = isPlayer ? (me.name || 'You') : (me.name || 'Player 1');
  $('opp-tag-name').textContent = opp.name || (isPlayer ? 'Opponent' : 'Player 2');
  $('me-stats').textContent = `${me.points} pts · ${me.tricks} tricks`;
  $('opp-stats').textContent = `${opp.points} pts · ${opp.tricks} tricks`;
  $('opp-dot').className = 'conn-dot ' + (opp.connected ? 'online' : (opp.present ? 'offline' : ''));
  $('me-progress').style.width = `${Math.min(100, (me.points / 120) * 100)}%`;
  $('opp-progress').style.width = `${Math.min(100, (opp.points / 120) * 100)}%`;

  // Opponent backs
  const oppHand = $('opp-hand');
  oppHand.innerHTML = '';
  const back = getPref('cardBack');
  for (let i = 0; i < (opp.handCount || 0); i++) oppHand.appendChild(cardBack(back));

  renderPhaseNote(s);
  renderTrick(s, viewSeat);
  renderTurn(s, viewSeat, onSkip);
  renderHand(s, viewSeat, isPlayer, onPlay);
  renderHistory(s, viewSeat);
  renderTrumpTracker(s);
  renderResult(s, viewSeat);
  renderDisconnect(s, viewSeat, isPlayer);
}

function renderPhaseNote(s) {
  const note = $('phase-note');
  const h = s.hand;
  if (!h) {
    note.textContent = '';
    return;
  }
  if (s.config.mode === 'draw' && h.drawPhase) {
    note.textContent = `Draw phase — stock: ${h.stockCount} · play any card`;
  } else if (s.config.mode === 'draw') {
    note.textContent = 'Endgame — follow suit';
  } else {
    note.textContent = '';
  }
}

function renderTrick(s, viewSeat) {
  const trickEl = $('trick');
  const note = $('trick-note');
  trickEl.innerHTML = '';
  const h = s.hand;
  if (!h) {
    note.textContent = '';
    return;
  }

  const plays = h.currentTrick && h.currentTrick.length ? h.currentTrick : null;
  const showLast = !plays && h.lastTrick;
  const source = plays || (showLast ? h.lastTrick.plays : null);

  if (source) {
    for (const p of source) {
      const slot = document.createElement('div');
      slot.className = 'trick-slot' + (showLast ? ' faded' : ' played');
      const who = document.createElement('span');
      who.className = 'who';
      who.textContent = p.seat === viewSeat ? 'You' : seatLabel(s, p.seat, viewSeat);
      slot.appendChild(cardFace(p.card));
      slot.appendChild(who);
      trickEl.appendChild(slot);
    }
  }

  if (plays) {
    note.textContent = '';
  } else if (showLast) {
    const w = h.lastTrick.winner;
    note.textContent = `Trick won by ${w === viewSeat ? 'you' : seatLabel(s, w, viewSeat)} (+${h.lastTrick.points})`;
  } else if (h) {
    note.textContent = 'New hand — play the first card.';
  }
}

function renderTurn(s, viewSeat, onSkip) {
  const banner = $('turn-banner');
  const skip = $('skip-btn');
  const h = s.hand;
  skip.classList.add('hidden');
  skip.onclick = null;

  if (s.phase === 'betweenTricks') {
    banner.textContent = '';
    banner.className = 'turn-banner';
    if (s.role === 'player') {
      skip.classList.remove('hidden');
      skip.onclick = onSkip;
    }
    return;
  }
  if (s.phase !== 'playing' || !h) {
    banner.textContent = '';
    banner.className = 'turn-banner';
    return;
  }
  if (s.role === 'spectator') {
    banner.textContent = `${seatLabel(s, h.turn, viewSeat)} to play`;
    banner.className = 'turn-banner';
    return;
  }
  if (h.yourTurn) {
    banner.textContent = h.currentTrick && h.currentTrick.length
      ? 'Your turn — respond to the led card'
      : 'Your turn — lead a card';
    banner.className = 'turn-banner you';
  } else {
    banner.textContent = `Waiting for ${seatLabel(s, 1 - viewSeat, viewSeat)}…`;
    banner.className = 'turn-banner';
  }
}

function renderHand(s, viewSeat, isPlayer, onPlay) {
  const handEl = $('my-hand');
  handEl.innerHTML = '';
  const h = s.hand;
  if (!h) return;

  if (!isPlayer) {
    // Spectator: show face-down backs for the bottom seat.
    const back = getPref('cardBack');
    for (let i = 0; i < s.seats[viewSeat].handCount; i++) handEl.appendChild(cardBack(back));
    return;
  }

  const legal = new Set(h.yourTurn ? h.legal : []);
  for (const card of h.yourCards || []) {
    handEl.appendChild(cardButton(card, { playable: legal.has(card), onPlay }));
  }
}

function renderHistory(s, viewSeat) {
  const list = $('trick-history');
  list.innerHTML = '';
  const h = s.hand;
  if (!h || !h.history) return;
  h.history.forEach((t, i) => {
    const li = document.createElement('li');
    const idx = document.createElement('span');
    idx.className = 'h-idx';
    idx.textContent = `${i + 1}`;
    const cards = document.createElement('span');
    cards.className = 'h-cards';
    for (const p of t.plays) cards.appendChild(cardFace(p.card, { small: true }));
    const win = document.createElement('span');
    win.className = 'h-win';
    win.textContent = `${t.winner === viewSeat ? 'You' : seatLabel(s, t.winner, viewSeat)} +${t.points}`;
    li.append(idx, cards, win);
    list.appendChild(li);
  });
}

function renderTrumpTracker(s) {
  const el = $('trump-tracker');
  const h = s.hand;
  if (!h) {
    el.innerHTML = '';
    return;
  }
  const played = new Set(h.trumpPlayed || []);
  const remaining = TRUMP_ORDER.filter((c) => !played.has(c));
  el.innerHTML = `<div class="tracker-label">Trump remaining: ${remaining.length}/14</div>`;
  const row = document.createElement('div');
  row.className = 'tracker-row';
  for (const c of TRUMP_ORDER) {
    const face = cardFace(c, { small: true });
    if (played.has(c)) face.classList.add('spent');
    row.appendChild(face);
  }
  el.appendChild(row);
}

function renderResult(s, viewSeat) {
  const overlay = $('result-overlay');
  const matchOver = s.phase === 'matchover';
  if ((s.phase === 'handover' || matchOver) && s.result) {
    const title = $('result-title');
    const detail = $('result-detail');
    const tier = $('result-tier');
    const r = s.result;
    const youWon = r.winner === viewSeat;

    if (matchOver) {
      const matchWinnerIsYou = s.match.winner === viewSeat;
      title.textContent = matchWinnerIsYou ? 'You win the match! 🏆' : 'Match over';
      title.className = matchWinnerIsYou ? 'win' : 'loss';
    } else if (r.winner === 'tie') {
      title.textContent = "Hand tied";
      title.className = '';
    } else {
      title.textContent = youWon ? 'You win the hand! 🎉' : 'You lost the hand';
      title.className = youWon ? 'win' : 'loss';
    }

    const myPts = r.cardPoints[viewSeat];
    const oppPts = r.cardPoints[1 - viewSeat];
    detail.textContent = `Card points — you ${myPts} · ${oppPts} opponent`;

    if (r.tier && r.tier !== 'normal' && r.tier !== 'tie') {
      tier.textContent = `${r.tier.toUpperCase()} · +${r.gamePoints} game points`;
      tier.classList.remove('hidden');
    } else {
      tier.classList.add('hidden');
    }

    const btn = $('rematch-btn');
    const wait = $('rematch-wait');
    btn.textContent = matchOver ? 'Start new match' : 'Play again';
    const meReady = s.rematchReady[viewSeat];
    const oppReady = s.rematchReady[1 - viewSeat];
    if (s.role !== 'player') {
      btn.classList.add('hidden');
      wait.classList.remove('hidden');
      wait.textContent = 'Spectating…';
    } else if (meReady) {
      btn.classList.add('hidden');
      wait.classList.remove('hidden');
      wait.textContent = 'Waiting for opponent…';
    } else {
      btn.classList.remove('hidden');
      wait.classList.toggle('hidden', !oppReady);
      if (oppReady) wait.textContent = `${s.seats[1 - viewSeat].name || 'Opponent'} is ready`;
    }
    overlay.classList.remove('hidden');
  } else {
    overlay.classList.add('hidden');
  }
}

function renderDisconnect(s, viewSeat, isPlayer) {
  const banner = $('disconnect-banner');
  const opp = s.seats[1 - viewSeat];
  const show = isPlayer && opp.present && !opp.connected &&
    ['playing', 'betweenTricks', 'handover'].includes(s.phase);
  banner.classList.toggle('hidden', !show);
  if (show) {
    $('disconnect-detail').textContent = `${opp.name || 'Your opponent'} dropped — waiting for them to reconnect…`;
  }
}

export { seatLabel };
