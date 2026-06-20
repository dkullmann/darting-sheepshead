// Card constants and DOM builders shared across the UI.

export const SUIT_SYMBOL = { C: '♣', S: '♠', H: '♥', D: '♦' };
export const SUIT_NAME = { C: 'Clubs', S: 'Spades', H: 'Hearts', D: 'Diamonds' };
export const RANK_NAME = { 7: 'Seven', 8: 'Eight', 9: 'Nine', T: 'Ten', J: 'Jack', Q: 'Queen', K: 'King', A: 'Ace' };
export const RED_SUITS = new Set(['H', 'D']);
export const TRUMP_ORDER = [
  'QC', 'QS', 'QH', 'QD', 'JC', 'JS', 'JH', 'JD',
  'AD', 'TD', 'KD', '9D', '8D', '7D',
];
export const TRUMP_SET = new Set(TRUMP_ORDER);

export const isTrump = (card) => TRUMP_SET.has(card);
export const rankLabel = (r) => (r === 'T' ? '10' : r);

export function cardLabel(card) {
  const base = `${RANK_NAME[card[0]]} of ${SUIT_NAME[card[1]]}`;
  return isTrump(card) ? `${base}, trump` : base;
}

function innerHtml(card) {
  const suit = card[1];
  const sym = SUIT_SYMBOL[suit];
  const r = rankLabel(card[0]);
  return `
    <span class="corner tl" aria-hidden="true">${r}<span>${sym}</span></span>
    <span class="pip" aria-hidden="true">${sym}</span>
    <span class="corner br" aria-hidden="true">${r}<span>${sym}</span></span>
    ${isTrump(card) ? '<span class="trump-mark" aria-hidden="true">★</span>' : ''}`;
}

function classes(card, small) {
  const c = ['card'];
  if (small) c.push('small');
  c.push(RED_SUITS.has(card[1]) ? 'red' : 'black');
  if (isTrump(card)) c.push('trump');
  return c.join(' ');
}

// Interactive hand card (a real button for keyboard + screen-reader support).
export function cardButton(card, { playable = false, onPlay }) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = classes(card, false);
  el.dataset.card = card;
  el.innerHTML = innerHtml(card);
  el.setAttribute('aria-label', `${cardLabel(card)}${playable ? ', playable' : ''}`);
  if (playable) {
    el.classList.add('playable');
    el.addEventListener('click', () => onPlay(card, el));
  } else {
    el.classList.add('disabled');
    el.disabled = true;
  }
  return el;
}

// Non-interactive card face (trick area, history).
export function cardFace(card, { small = false } = {}) {
  const el = document.createElement('span');
  el.className = classes(card, small);
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', cardLabel(card));
  el.innerHTML = innerHtml(card);
  return el;
}

export function cardBack(style = 'blue') {
  const el = document.createElement('span');
  el.className = `card-back back-${style}`;
  el.setAttribute('aria-hidden', 'true');
  return el;
}
