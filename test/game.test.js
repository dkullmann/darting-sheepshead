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
  TRUMP_ORDER,
  SheepsheadHand,
} from '../src/game.js';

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

test('a full hand plays out to 16 tricks and 120 points', () => {
  // Deterministic RNG so the run is reproducible.
  let s = 42;
  const rng = () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
  const game = new SheepsheadHand({ firstLeader: 0, rng });
  let guard = 0;
  while (!game.finished) {
    const legal = game.legalFor(game.turn);
    assert.ok(legal.length > 0, 'current player always has a legal move');
    game.play(game.turn, legal[0]);
    if (++guard > 100) throw new Error('game did not terminate');
  }
  assert.equal(game.tricksPlayed, 16);
  assert.equal(game.points[0] + game.points[1], 120);
  assert.equal(game.trickCounts[0] + game.trickCounts[1], 16);
  assert.ok([0, 1, 'tie'].includes(game.winner));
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
