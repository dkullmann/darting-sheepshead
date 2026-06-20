import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDeck,
  pointsOf,
  isTrump,
  effectiveSuit,
  legalMoves,
  trickWinner,
  trickPoints,
  cardName,
  lowestValueCard,
  TRUMP_ORDER,
  SheepsheadHand,
} from '../src/game.js';

// Deterministic RNG factory so hands are reproducible across runs.
function seededRng(seed) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

function playOut(game) {
  let guard = 0;
  while (!game.finished) {
    const legal = game.legalFor(game.turn);
    if (!legal.length) throw new Error('no legal move');
    game.play(game.turn, legal[0]);
    if (++guard > 200) throw new Error('did not terminate');
  }
  return game;
}

test('deck has 32 unique cards worth 120 points total', () => {
  const deck = buildDeck();
  assert.equal(deck.length, 32);
  assert.equal(new Set(deck).size, 32);
  const total = deck.reduce((s, c) => s + pointsOf(c), 0);
  assert.equal(total, 120);
});

test('trump set is exactly the 14 expected cards', () => {
  const deck = buildDeck();
  const trumps = deck.filter(isTrump);
  assert.equal(trumps.length, 14);
  for (const t of TRUMP_ORDER) assert.ok(isTrump(t), `${t} should be trump`);
});

test('queens, jacks and diamonds are trump; other suits are fail', () => {
  assert.ok(isTrump('QH')); // queen of hearts is trump
  assert.ok(isTrump('JD'));
  assert.ok(isTrump('7D')); // any diamond is trump
  assert.ok(!isTrump('AH')); // ace of hearts is fail
  assert.equal(effectiveSuit('QH'), 'T');
  assert.equal(effectiveSuit('AH'), 'H');
});

test('must follow led fail suit when able', () => {
  const hand = ['AH', '7H', 'AS', 'QC'];
  assert.deepEqual(legalMoves(hand, 'KH').sort(), ['7H', 'AH']);
});

test('must follow trump when trump is led', () => {
  const hand = ['QC', 'JD', 'AH', 'AS']; // QC and JD are trump
  assert.deepEqual(legalMoves(hand, 'AD').sort(), ['JD', 'QC']);
});

test('may play anything when unable to follow', () => {
  const hand = ['AH', '7H', 'QC'];
  assert.deepEqual(legalMoves(hand, 'AS').sort(), ['7H', 'AH', 'QC']);
});

test('leading allows any card', () => {
  const hand = ['AH', '7H', 'QC'];
  assert.deepEqual(legalMoves(hand, null).sort(), ['7H', 'AH', 'QC']);
});

test('highest trump wins a trick', () => {
  const plays = [
    { seat: 0, card: 'JD' },
    { seat: 1, card: 'QC' },
  ];
  assert.equal(trickWinner(plays), 1);
});

test('off-suit fail discard cannot beat the led suit', () => {
  const plays = [
    { seat: 0, card: 'KH' }, // led hearts (4 pts)
    { seat: 1, card: 'AS' }, // ace of a different fail suit
  ];
  assert.equal(trickWinner(plays), 0);
  assert.equal(trickPoints(plays), 4 + 11);
});

test('higher fail card of led suit wins', () => {
  const plays = [
    { seat: 0, card: '7H' },
    { seat: 1, card: 'AH' },
  ];
  assert.equal(trickWinner(plays), 1);
});

test('trump beats any fail even when fail is led', () => {
  const plays = [
    { seat: 0, card: 'AH' },
    { seat: 1, card: '7D' }, // lowest trump
  ];
  assert.equal(trickWinner(plays), 1);
});

test('a full classic hand plays out to 16 tricks and 120 points', () => {
  const game = playOut(new SheepsheadHand({ firstLeader: 0, rng: seededRng(42) }));
  assert.equal(game.tricksPlayed, 16);
  assert.equal(game.points[0] + game.points[1], 120);
  assert.equal(game.trickCounts[0] + game.trickCounts[1], 16);
  assert.equal(game.history.length, 16);
  assert.ok([0, 1, 'tie'].includes(game.winner));
  assert.ok(game.result && game.result.gamePoints >= 0);
});

test('cardName produces accessible labels', () => {
  assert.equal(cardName('QC'), 'Queen of Clubs (trump)');
  assert.equal(cardName('AH'), 'Ace of Hearts');
  assert.equal(cardName('TD'), 'Ten of Diamonds (trump)');
});

test('lowestValueCard prefers fewest points then weakest', () => {
  // AH (11) vs 7H (0) vs KH (4) -> 7H is lowest value.
  assert.equal(lowestValueCard(['AH', '7H', 'KH']), '7H');
  // Among zero-point trump, the weakest (7D) is chosen over 8D/9D.
  assert.equal(lowestValueCard(['9D', '7D', '8D']), '7D');
});

test('draw mode deals 10 each with a 12-card stock', () => {
  const game = new SheepsheadHand({ mode: 'draw', rng: seededRng(7) });
  assert.equal(game.hands[0].length, 10);
  assert.equal(game.hands[1].length, 10);
  assert.equal(game.stock.length, 12);
  assert.equal(game.drawPhase, true);
  assert.equal(game.followSuitEnforced, false);
});

test('draw mode: follow-suit is free during the draw phase', () => {
  const game = new SheepsheadHand({ mode: 'draw', rng: seededRng(7) });
  // Whoever leads, the responder may play anything while the stock has cards.
  const leader = game.turn;
  const led = game.legalFor(leader)[0];
  game.play(leader, led);
  const responder = game.turn;
  // Every remaining card is legal regardless of the led suit.
  assert.equal(game.legalFor(responder).length, game.hands[responder].length);
});

test('draw mode plays out to 16 tricks, 120 points, empty stock', () => {
  const game = playOut(new SheepsheadHand({ mode: 'draw', rng: seededRng(99) }));
  assert.equal(game.tricksPlayed, 16);
  assert.equal(game.stock.length, 0);
  assert.equal(game.points[0] + game.points[1], 120);
  assert.equal(game.history.length, 16);
});

test('draw mode enforces follow-suit once the stock is empty', () => {
  const game = new SheepsheadHand({ mode: 'draw', rng: seededRng(3) });
  // Play 6 tricks to exhaust the 12-card stock.
  while (game.stock.length > 0) {
    game.play(game.turn, game.legalFor(game.turn)[0]);
  }
  assert.equal(game.followSuitEnforced, true);
  // Construct a known follow-suit situation in the endgame.
  game.hands[0] = ['AH', 'QC'];
  game.hands[1] = ['KH', '7D'];
  game.turn = 0;
  game.leader = 0;
  game.currentTrick = [];
  game.play(0, 'AH'); // leads hearts
  assert.throws(() => game.play(1, '7D'), /Illegal card/); // must follow hearts
});

test('schwarz: opponent takes no trick yields 3 game points when enabled', () => {
  const game = new SheepsheadHand({ scoring: { schneider: true, schwarz: true } });
  // Seat 0 holds all 14 trump plus the two black aces; seat 1 holds the
  // remaining 16 fail cards. Seat 0 leads and wins every trick.
  game.hands[0] = TRUMP_ORDER.slice(0, 14).concat(['AC', 'AS']);
  game.hands[1] = [
    'TC', 'KC', '9C', '8C', '7C',
    'TS', 'KS', '9S', '8S', '7S',
    'AH', 'TH', 'KH', '9H', '8H', '7H',
  ];
  game.turn = 0;
  game.leader = 0;
  playOut(game);
  assert.equal(game.trickCounts[1], 0);
  assert.equal(game.result.tier, 'schwarz');
  assert.equal(game.result.gamePoints, 3);
  assert.equal(game.winner, 0);
});

test('last-trick bonus is applied before deciding the winner', () => {
  // Tie on card points; seat 1 took the last trick, so the +10 bonus wins it.
  const game = new SheepsheadHand({ scoring: { lastTrick: 10 } });
  game.points = [60, 60];
  game.trickCounts = [8, 8];
  game.lastTrick = { plays: [], winner: 1, points: 0 };
  game.tricksPlayed = 16;
  game._finalize();
  assert.equal(game.winner, 1);
  assert.equal(game.result.adjustedPoints[1], 70);
});

test('illegal plays are rejected', () => {
  const game = new SheepsheadHand({ firstLeader: 0 });
  assert.throws(() => game.play(1, game.hands[1][0]), /Not your turn/);
  // Force a known hand to test follow-suit enforcement.
  game.hands[0] = ['AH', 'QC'];
  game.hands[1] = ['KH', '7D'];
  game.turn = 0;
  game.leader = 0;
  game.currentTrick = [];
  game.play(0, 'AH'); // leads hearts
  assert.throws(() => game.play(1, '7D'), /Illegal card/); // must follow hearts
  game.play(1, 'KH');
});
