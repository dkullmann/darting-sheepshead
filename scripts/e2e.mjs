// Manual smoke test: drives two WebSocket clients through a full match against
// a running server (node server.js). Automated coverage lives in test/.
import { WebSocket } from 'ws';

const URL = process.env.URL || 'ws://localhost:3000/ws';
const MODE = process.env.MODE || 'classic';

function mkClient(label) {
  const ws = new WebSocket(URL);
  const c = { ws, label, state: null, seat: null, gameId: null };
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw);
    if (msg.type === 'created' || msg.type === 'joined') {
      c.seat = msg.seat;
      c.gameId = msg.gameId;
    } else if (msg.type === 'state') {
      c.state = msg;
      drive(c);
    } else if (msg.type === 'error') {
      console.log(`[${label}] ERROR`, msg.message);
    }
  });
  return c;
}

let plays = 0;
let hands = 0;
let rematched = false;

function drive(c) {
  const s = c.state;
  if (s.phase === 'betweenTricks') {
    c.ws.send(JSON.stringify({ type: 'skipTrick' }));
    return;
  }
  if (s.phase === 'playing' && s.hand && s.hand.yourTurn && s.hand.legal.length) {
    plays++;
    c.ws.send(JSON.stringify({ type: 'play', card: s.hand.legal[0] }));
    return;
  }
  if ((s.phase === 'handover' || s.phase === 'matchover') && s.result) {
    if (c.seat === 0 && s.handNumber > hands) {
      hands = s.handNumber;
      console.log(`[hand ${s.handNumber}] ${s.result.winner === 'tie' ? 'tie' : 'seat ' + s.result.winner + ' wins'} ` +
        `points ${s.result.cardPoints.join('-')} tier ${s.result.tier} · match ${s.match.scores.join('-')}`);
      if (s.result.cardPoints[0] + s.result.cardPoints[1] !== 120) {
        console.log('!!! points do not sum to 120');
        process.exit(1);
      }
    }
    if (s.phase === 'matchover') {
      console.log(`MATCH OVER. plays=${plays}, hands=${hands}`);
      process.exit(0);
    }
    // Both players ready up for the next hand.
    c.ws.send(JSON.stringify({ type: 'rematch' }));
    rematched = true;
  }
}

void rematched;
const a = mkClient('A');
a.ws.on('open', () => a.ws.send(JSON.stringify({ type: 'create', name: 'Alice', config: { mode: MODE, matchTarget: 2 } })));

let joined = false;
const poll = setInterval(() => {
  if (a.gameId && !joined) {
    joined = true;
    const b = mkClient('B');
    b.ws.on('open', () => b.ws.send(JSON.stringify({ type: 'join', gameId: a.gameId, name: 'Bob' })));
    clearInterval(poll);
  }
}, 50);

setTimeout(() => { console.log('TIMEOUT'); process.exit(2); }, 20000);
