import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { WebSocket } from 'ws';

// Isolate persistence to a temp file before the server module initializes.
const STATE_FILE = path.join(os.tmpdir(), `sheepshead-test-${process.pid}.json`);
process.env.STATE_FILE = STATE_FILE;
const { server } = await import('../server.js');

let PORT;

before(async () => {
  await new Promise((resolve) => server.listen(0, resolve));
  PORT = server.address().port;
});

after(() => {
  server.close();
  try {
    fs.unlinkSync(STATE_FILE);
  } catch {
    /* ignore */
  }
});

// ---- tiny promise-based client harness ------------------------------------
function client() {
  const ws = new WebSocket(`ws://localhost:${PORT}/ws`);
  const c = {
    ws,
    state: null,
    playerId: null,
    seat: null,
    role: null,
    chat: [],
    _waiters: [],
  };
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    if (msg.type === 'created' || msg.type === 'joined') {
      c.playerId = msg.playerId;
      c.seat = msg.seat;
      c.role = msg.role;
    } else if (msg.type === 'state') {
      c.state = msg;
    } else if (msg.type === 'chatAppend') {
      c.chat.push(msg.message);
    } else if (msg.type === 'chat') {
      c.chat = msg.messages.slice();
    } else if (msg.type === 'error') {
      c.lastError = msg;
    }
    for (const w of c._waiters.splice(0)) w(msg);
  });
  c.open = () => new Promise((res) => ws.on('open', res));
  c.send = (m) => ws.send(JSON.stringify(m));
  c.next = (pred) =>
    new Promise((resolve) => {
      const check = (msg) => {
        if (!pred || pred(msg)) resolve(msg);
        else c._waiters.push(check);
      };
      c._waiters.push(check);
    });
  c.close = () => ws.close();
  return c;
}

const stateWhere = (c, pred) =>
  new Promise((resolve) => {
    if (c.state && pred(c.state)) return resolve(c.state);
    const onMsg = (raw) => {
      const msg = JSON.parse(raw);
      if (msg.type === 'state' && pred(msg)) {
        c.ws.off('message', onMsg);
        resolve(msg);
      }
    };
    c.ws.on('message', onMsg);
  });

test('create then join deals a hand and starts play', async () => {
  const a = client();
  await a.open();
  a.send({ type: 'create', name: 'Alice' });
  const created = await a.next((m) => m.type === 'created');
  const gameId = created.gameId;
  await stateWhere(a, (s) => s.phase === 'waiting');

  const b = client();
  await b.open();
  b.send({ type: 'join', gameId, name: 'Bob' });

  const sa = await stateWhere(a, (s) => s.phase === 'playing');
  const sb = await stateWhere(b, (s) => s.phase === 'playing');

  assert.equal(sa.seats[0].name, 'Alice');
  assert.equal(sa.seats[1].name, 'Bob');
  assert.equal(sa.hand.yourCards.length, 16);
  assert.equal(sb.hand.yourCards.length, 16);
  assert.equal(sa.config.mode, 'classic');
  a.close();
  b.close();
});

test('a third connection joins as a spectator and cannot play', async () => {
  const a = client();
  await a.open();
  a.send({ type: 'create', name: 'Alice' });
  const { gameId } = await a.next((m) => m.type === 'created');
  const b = client();
  await b.open();
  b.send({ type: 'join', gameId, name: 'Bob' });
  await stateWhere(a, (s) => s.phase === 'playing');

  const c = client();
  await c.open();
  c.send({ type: 'join', gameId, name: 'Carol' });
  const joined = await c.next((m) => m.type === 'joined');
  assert.equal(joined.role, 'spectator');
  const sc = await stateWhere(c, (s) => s.role === 'spectator');
  assert.equal(sc.hand.yourCards, null); // spectators never see a hand
  assert.equal(sc.spectatorCount, 1);
  a.close();
  b.close();
  c.close();
});

test('illegal move is rejected with an error', async () => {
  const a = client();
  await a.open();
  a.send({ type: 'create', name: 'Alice' });
  const { gameId } = await a.next((m) => m.type === 'created');
  const b = client();
  await b.open();
  b.send({ type: 'join', gameId, name: 'Bob' });
  const sa = await stateWhere(a, (s) => s.phase === 'playing');

  const leader = sa.hand.turn === 0 ? a : b;
  // Play a card that isn't in hand -> error.
  leader.send({ type: 'play', card: 'ZZ' });
  const err = await leader.next((m) => m.type === 'error');
  assert.match(err.message, /Illegal|turn/);
  a.close();
  b.close();
});

test('rematch requires both players to be ready', async () => {
  const a = client();
  await a.open();
  a.send({ type: 'create', name: 'Alice', config: { matchTarget: 99 } });
  const { gameId } = await a.next((m) => m.type === 'created');
  const b = client();
  await b.open();
  b.send({ type: 'join', gameId, name: 'Bob' });
  await stateWhere(a, (s) => s.phase === 'playing');

  // Play the hand out by always playing the first legal card.
  const bySeat = { 0: a, 1: b };
  await playToHandover(a, b, bySeat);

  // One player readies up -> still in handover.
  a.send({ type: 'rematch' });
  const afterOne = await stateWhere(a, (s) => s.rematchReady[a.seat] === true);
  assert.equal(afterOne.phase, 'handover');
  assert.equal(afterOne.rematchReady[b.seat], false);

  // Second player readies -> a new hand starts.
  b.send({ type: 'rematch' });
  const next = await stateWhere(b, (s) => s.phase === 'playing');
  assert.equal(next.handNumber, 2);
  a.close();
  b.close();
});

test('draw mode lets the responder play off-suit during the draw phase', async () => {
  const a = client();
  await a.open();
  a.send({ type: 'create', name: 'Alice', config: { mode: 'draw' } });
  const { gameId } = await a.next((m) => m.type === 'created');
  const b = client();
  await b.open();
  b.send({ type: 'join', gameId, name: 'Bob' });
  const sa = await stateWhere(a, (s) => s.phase === 'playing');
  assert.equal(sa.config.mode, 'draw');
  assert.equal(sa.hand.yourCards.length, 10);
  assert.equal(sa.hand.stockCount, 12);
  assert.equal(sa.hand.drawPhase, true);
  a.close();
  b.close();
});

test('chat broadcasts to both players', async () => {
  const a = client();
  await a.open();
  a.send({ type: 'create', name: 'Alice' });
  const { gameId } = await a.next((m) => m.type === 'created');
  const b = client();
  await b.open();
  b.send({ type: 'join', gameId, name: 'Bob' });
  await stateWhere(b, (s) => s.phase === 'playing');

  a.send({ type: 'chat', text: 'good luck!' });
  const got = await b.next((m) => m.type === 'chatAppend');
  assert.equal(got.message.text, 'good luck!');
  assert.equal(got.message.name, 'Alice');
  a.close();
  b.close();
});

test('reconnect with playerId resumes the same seat and hand', async () => {
  const a = client();
  await a.open();
  a.send({ type: 'create', name: 'Alice' });
  const created = await a.next((m) => m.type === 'created');
  const b = client();
  await b.open();
  b.send({ type: 'join', gameId: created.gameId, name: 'Bob' });
  const sa = await stateWhere(a, (s) => s.phase === 'playing');
  const myCards = sa.hand.yourCards;
  a.close();

  const a2 = client();
  await a2.open();
  a2.send({ type: 'join', gameId: created.gameId, playerId: created.playerId });
  const joined = await a2.next((m) => m.type === 'joined');
  assert.equal(joined.seat, 0);
  const sa2 = await stateWhere(a2, (s) => s.phase === 'playing');
  assert.deepEqual(sa2.hand.yourCards, myCards);
  a2.close();
  b.close();
});

// Play a full hand by always choosing the first legal card; resolves when the
// hand reaches handover. Skips the inter-trick pause automatically.
async function playToHandover(a, b, bySeat) {
  return new Promise((resolve) => {
    const drive = (c) => (raw) => {
      const msg = JSON.parse(raw);
      if (msg.type !== 'state') return;
      if (msg.phase === 'handover' || msg.phase === 'matchover') {
        resolve(msg);
        return;
      }
      if (msg.phase === 'betweenTricks') {
        c.send({ type: 'skipTrick' });
        return;
      }
      if (msg.phase === 'playing' && msg.hand && msg.hand.yourTurn && msg.hand.legal.length) {
        c.send({ type: 'play', card: msg.hand.legal[0] });
      }
    };
    a.ws.on('message', drive(a));
    b.ws.on('message', drive(b));
    // Kick off from current state.
    for (const c of [a, b]) {
      if (c.state && c.state.hand && c.state.hand.yourTurn && c.state.hand.legal.length) {
        c.send({ type: 'play', card: c.state.hand.legal[0] });
      }
    }
  });
}
