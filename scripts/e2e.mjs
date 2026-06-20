import { WebSocket } from 'ws';

const URL = 'ws://localhost:3000/ws';

function mkClient(label) {
  const ws = new WebSocket(URL);
  const c = { ws, label, state: null, playerId: null, gameId: null, seat: null };
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    if (msg.type === 'created' || msg.type === 'joined') {
      c.playerId = msg.playerId; c.gameId = msg.gameId; c.seat = msg.seat;
    } else if (msg.type === 'state') {
      c.state = msg;
      maybePlay(c);
    } else if (msg.type === 'error') {
      console.log(`[${label}] ERROR`, msg);
    }
  });
  return c;
}

let plays = 0;
let handsFinished = 0;
let rematchRequested = false;

function maybePlay(c) {
  const s = c.state;
  if (!s) return;
  if (s.phase === 'playing' && s.yourTurn && s.legal && s.legal.length) {
    const card = s.legal[0];
    plays++;
    c.ws.send(JSON.stringify({ type: 'play', card }));
  } else if (s.phase === 'handover' && s.result) {
    if (c.seat === 0) handleHandover(c);
  }
}

function handleHandover(c) {
  handsFinished++;
  const s = c.state;
  console.log(`[hand ${s.handNumber}] result for seat0:`, s.result.outcome,
    `(${s.result.yourPoints}-${s.result.opponentPoints})`, 'match', s.matchScores);
  if (s.result.yourPoints + s.result.opponentPoints !== 120) {
    console.log('!!! points do not sum to 120');
    process.exit(1);
  }
  if (!rematchRequested) {
    rematchRequested = true;
    console.log('requesting rematch…');
    c.ws.send(JSON.stringify({ type: 'rematch' }));
  } else {
    console.log(`DONE. total plays=${plays}, hands=${handsFinished}`);
    process.exit(0);
  }
}

const a = mkClient('A');
a.ws.on('open', () => a.ws.send(JSON.stringify({ type: 'create', name: 'Alice' })));

let joined = false;
const poll = setInterval(() => {
  if (a.gameId && !joined) {
    joined = true;
    const b = mkClient('B');
    b.ws.on('open', () => b.ws.send(JSON.stringify({ type: 'join', gameId: a.gameId, name: 'Bob' })));
    clearInterval(poll);
  }
}, 50);

setTimeout(() => { console.log('TIMEOUT — stuck'); process.exit(2); }, 10000);
