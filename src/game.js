// Pure Sheepshead game logic for the two-handed variant.
//
// Cards are encoded as two characters: rank + suit.
//   rank: 7 8 9 T J Q K A   (T = ten)
//   suit: C S H D           (clubs spades hearts diamonds)
// e.g. 'QC' = queen of clubs, 'TD' = ten of diamonds, '7H' = seven of hearts.

export const SUITS = ['C', 'S', 'H', 'D'];
export const RANKS = ['7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];

// Card point values. The whole deck totals 120 points.
const POINTS = { A: 11, T: 10, K: 4, Q: 3, J: 2, 9: 0, 8: 0, 7: 0 };

// Trump, strongest first: all queens, all jacks, then the diamond suit.
export const TRUMP_ORDER = [
  'QC', 'QS', 'QH', 'QD',
  'JC', 'JS', 'JH', 'JD',
  'AD', 'TD', 'KD', '9D', '8D', '7D',
];

// Fail (non-trump) suit ranking, strongest first.
const FAIL_ORDER = ['A', 'T', 'K', '9', '8', '7'];

export function rankOf(card) {
  return card[0];
}

export function suitOf(card) {
  return card[1];
}

export function pointsOf(card) {
  return POINTS[rankOf(card)];
}

export function isTrump(card) {
  return TRUMP_ORDER.includes(card);
}

// The suit used for the follow-suit rule: trump cards count as the single
// "trump suit"; everything else counts as its natural fail suit.
export function effectiveSuit(card) {
  return isTrump(card) ? 'T' : suitOf(card);
}

// Stable display ordering: trump strongest-first, then fail suits grouped.
const FAIL_SUIT_GROUP = { C: 0, S: 1, H: 2 };
function sortIndex(card) {
  if (isTrump(card)) return TRUMP_ORDER.indexOf(card);
  return 14 + FAIL_SUIT_GROUP[suitOf(card)] * 6 + FAIL_ORDER.indexOf(rankOf(card));
}

export function sortCards(cards) {
  return cards.slice().sort((a, b) => sortIndex(a) - sortIndex(b));
}

export function buildDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push(rank + suit);
    }
  }
  return deck;
}

// Fisher-Yates shuffle. Accepts an optional RNG for deterministic tests.
export function shuffle(deck, rng = Math.random) {
  const out = deck.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// Strength of a card within a trick. Lower number = stronger.
// Trump always beats fail. Among fail cards only the led suit can score, which
// the caller enforces by passing the led suit.
function strength(card, ledSuit) {
  if (isTrump(card)) {
    return TRUMP_ORDER.indexOf(card); // 0..13, strongest = 0
  }
  if (suitOf(card) === ledSuit) {
    return 100 + FAIL_ORDER.indexOf(rankOf(card)); // ranked below all trump
  }
  return 1000; // off-suit discard, can never win
}

// Cards in `hand` that may legally be played given the card already led.
// `ledCard` is null when the player is leading the trick.
export function legalMoves(hand, ledCard) {
  if (!ledCard) return hand.slice();
  const ledSuit = effectiveSuit(ledCard);
  const matching = hand.filter((c) => effectiveSuit(c) === ledSuit);
  return matching.length > 0 ? matching : hand.slice();
}

// Given a completed two-card trick, return the index (0 or 1) of the winner.
// `plays` is [{ seat, card }, ...] in the order the cards were played.
export function trickWinner(plays) {
  const ledSuit = isTrump(plays[0].card) ? null : suitOf(plays[0].card);
  let best = plays[0];
  for (const play of plays.slice(1)) {
    if (strength(play.card, ledSuit) < strength(best.card, ledSuit)) {
      best = play;
    }
  }
  return best.seat;
}

export function trickPoints(plays) {
  return plays.reduce((sum, p) => sum + pointsOf(p.card), 0);
}

// A full hand of two-handed Sheepshead.
// Seats are 0 and 1. The whole 32-card deck is dealt, 16 cards each.
export class SheepsheadHand {
  constructor({ firstLeader = 0, rng = Math.random } = {}) {
    const deck = shuffle(buildDeck(), rng);
    this.hands = [deck.slice(0, 16), deck.slice(16, 32)];
    this.taken = [[], []]; // cards won, per seat
    this.points = [0, 0];
    this.trickCounts = [0, 0];
    this.currentTrick = []; // [{ seat, card }]
    this.lastTrick = null; // { plays, winner } of the previously completed trick
    this.leader = firstLeader;
    this.turn = firstLeader;
    this.tricksPlayed = 0;
    this.finished = false;
    this.winner = null; // 0, 1, or 'tie'
  }

  handOf(seat) {
    return this.hands[seat];
  }

  legalFor(seat) {
    if (this.finished || seat !== this.turn) return [];
    const led = this.currentTrick.length ? this.currentTrick[0].card : null;
    return legalMoves(this.hands[seat], led);
  }

  // Play a card for `seat`. Returns { trickComplete, winner? } or throws on an
  // illegal move.
  play(seat, card) {
    if (this.finished) throw new Error('Hand is over');
    if (seat !== this.turn) throw new Error('Not your turn');
    if (!this.legalFor(seat).includes(card)) throw new Error('Illegal card');

    this.hands[seat] = this.hands[seat].filter((c) => c !== card);
    this.currentTrick.push({ seat, card });

    if (this.currentTrick.length < 2) {
      this.turn = 1 - seat;
      return { trickComplete: false };
    }

    const winner = trickWinner(this.currentTrick);
    const pts = trickPoints(this.currentTrick);
    this.taken[winner].push(...this.currentTrick.map((p) => p.card));
    this.points[winner] += pts;
    this.trickCounts[winner] += 1;
    this.lastTrick = { plays: this.currentTrick, winner };
    this.currentTrick = [];
    this.leader = winner;
    this.turn = winner;
    this.tricksPlayed += 1;

    if (this.tricksPlayed === 16) {
      this.finished = true;
      if (this.points[0] > this.points[1]) this.winner = 0;
      else if (this.points[1] > this.points[0]) this.winner = 1;
      else this.winner = 'tie';
    }

    return { trickComplete: true, winner };
  }
}
