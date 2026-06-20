// Pure Sheepshead game logic for the two-handed variant.
//
// Cards are encoded as two characters: rank + suit.
//   rank: 7 8 9 T J Q K A   (T = ten)
//   suit: C S H D           (clubs spades hearts diamonds)
// e.g. 'QC' = queen of clubs, 'TD' = ten of diamonds, '7H' = seven of hearts.
//
// Two game modes are supported:
//   classic — deal 16 cards each, follow-suit enforced throughout (16 tricks).
//   draw    — deal 10 each + a 12-card stock. While the stock has cards you may
//             play anything; after each trick the winner then loser draws one.
//             Once the stock is empty, follow-suit is enforced for the last 10
//             tricks. Still 16 tricks / 120 points total.

export const SUITS = ['C', 'S', 'H', 'D'];
export const RANKS = ['7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];

// Card point values. The whole deck totals 120 points.
const POINTS = { A: 11, T: 10, K: 4, Q: 3, J: 2, 9: 0, 8: 0, 7: 0 };

// Human-readable rank/suit names (used for accessible labels).
const RANK_NAME = { 7: 'Seven', 8: 'Eight', 9: 'Nine', T: 'Ten', J: 'Jack', Q: 'Queen', K: 'King', A: 'Ace' };
const SUIT_NAME = { C: 'Clubs', S: 'Spades', H: 'Hearts', D: 'Diamonds' };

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

export function cardName(card) {
  const base = `${RANK_NAME[rankOf(card)]} of ${SUIT_NAME[suitOf(card)]}`;
  return isTrump(card) ? `${base} (trump)` : base;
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

// The card a player would least mind losing: fewest points, then weakest.
// Used by the optional turn timer to auto-play.
export function lowestValueCard(cards) {
  return cards
    .slice()
    .sort((a, b) => pointsOf(a) - pointsOf(b) || sortIndex(b) - sortIndex(a))[0];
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

const DEFAULT_SCORING = { schneider: false, schwarz: false, lastTrick: 0 };

// A full hand of two-handed Sheepshead. Seats are 0 and 1.
export class SheepsheadHand {
  constructor({ mode = 'classic', firstLeader = 0, scoring = {}, rng = Math.random } = {}) {
    this.mode = mode === 'draw' ? 'draw' : 'classic';
    this.scoring = { ...DEFAULT_SCORING, ...scoring };

    const deck = shuffle(buildDeck(), rng);
    if (this.mode === 'draw') {
      this.hands = [deck.slice(0, 10), deck.slice(10, 20)];
      this.stock = deck.slice(20, 32); // 12 cards
    } else {
      this.hands = [deck.slice(0, 16), deck.slice(16, 32)];
      this.stock = [];
    }

    this.taken = [[], []]; // cards won, per seat
    this.points = [0, 0]; // card points won, per seat (sums to 120 at the end)
    this.trickCounts = [0, 0];
    this.currentTrick = []; // [{ seat, card }]
    this.history = []; // [{ plays, winner, points }] completed tricks
    this.trumpPlayed = []; // trump cards seen so far (for the tracker)
    this.lastTrick = null; // { plays, winner, points } of the previous trick
    this.leader = firstLeader;
    this.turn = firstLeader;
    this.tricksPlayed = 0;
    this.finished = false;
    this.winner = null; // 0, 1, or 'tie'
    this.result = null; // detailed scoring breakdown (see _finalize)
  }

  // Draw mode: while the stock holds cards you may play anything. Once it is
  // empty (or always in classic) follow-suit is enforced.
  get followSuitEnforced() {
    return this.mode === 'classic' || this.stock.length === 0;
  }

  get drawPhase() {
    return this.mode === 'draw' && this.stock.length > 0;
  }

  handOf(seat) {
    return this.hands[seat];
  }

  legalFor(seat) {
    if (this.finished || seat !== this.turn) return [];
    if (!this.followSuitEnforced) return this.hands[seat].slice();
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
    if (isTrump(card)) this.trumpPlayed.push(card);

    if (this.currentTrick.length < 2) {
      this.turn = 1 - seat;
      return { trickComplete: false };
    }

    const plays = this.currentTrick;
    const winner = trickWinner(plays);
    const pts = trickPoints(plays);
    this.taken[winner].push(...plays.map((p) => p.card));
    this.points[winner] += pts;
    this.trickCounts[winner] += 1;
    const record = { plays, winner, points: pts };
    this.history.push(record);
    this.lastTrick = record;
    this.currentTrick = [];
    this.leader = winner;
    this.turn = winner;
    this.tricksPlayed += 1;

    // Draw phase: winner draws first, then loser, until the stock is empty.
    if (this.mode === 'draw' && this.stock.length > 0) {
      this.hands[winner].push(this.stock.shift());
      if (this.stock.length > 0) this.hands[1 - winner].push(this.stock.shift());
    }

    if (this.tricksPlayed === 16) this._finalize();

    return { trickComplete: true, winner };
  }

  _finalize() {
    this.finished = true;
    const cardPoints = [this.points[0], this.points[1]];
    const adjusted = cardPoints.slice();
    const ltWinner = this.lastTrick ? this.lastTrick.winner : null;
    if (this.scoring.lastTrick > 0 && ltWinner !== null) {
      adjusted[ltWinner] += this.scoring.lastTrick;
    }

    let winner;
    if (adjusted[0] > adjusted[1]) winner = 0;
    else if (adjusted[1] > adjusted[0]) winner = 1;
    else winner = 'tie';
    this.winner = winner;

    let tier = 'tie';
    let gamePoints = 0;
    if (winner !== 'tie') {
      const loser = 1 - winner;
      if (this.trickCounts[loser] === 0) tier = 'schwarz';
      else if (cardPoints[loser] < 31) tier = 'schneider';
      else tier = 'normal';

      if (this.scoring.schwarz && tier === 'schwarz') gamePoints = 3;
      else if (this.scoring.schneider && (tier === 'schneider' || tier === 'schwarz')) gamePoints = 2;
      else gamePoints = 1;
    }

    this.result = {
      winner,
      tier,
      gamePoints,
      cardPoints,
      adjustedPoints: adjusted,
      lastTrickWinner: ltWinner,
    };
  }
}
