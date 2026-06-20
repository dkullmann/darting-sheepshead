import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { SheepsheadHand, sortCards } from './src/game.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = process.env.PORT || 3000;

// ---------------------------------------------------------------------------
// Static file server
// ---------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
};

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const filePath = path.join(PUBLIC_DIR, rel);

  // Prevent path traversal outside the public directory.
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403).end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      // SPA-style fallback: unknown routes serve the app shell.
      fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, shell) => {
        if (e2) {
          res.writeHead(404).end('Not found');
        } else {
          res.writeHead(200, { 'Content-Type': MIME['.html'] }).end(shell);
        }
      });
      return;
    }
    const type = MIME[path.extname(filePath)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type }).end(data);
  });
}

const server = http.createServer(serveStatic);

// ---------------------------------------------------------------------------
// Room / game management
// ---------------------------------------------------------------------------
const rooms = new Map(); // gameId -> Room
const ROOM_TTL_MS = 60 * 60 * 1000; // drop idle rooms after an hour

function makeGameId() {
  // Short, unambiguous, URL-friendly code.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let id;
  do {
    id = Array.from(crypto.randomBytes(6), (b) => alphabet[b % alphabet.length]).join('');
  } while (rooms.has(id));
  return id;
}

function createRoom() {
  const room = {
    id: makeGameId(),
    players: [], // { id, name, seat, ws, connected }
    hand: null,
    phase: 'waiting', // waiting | playing | handover
    matchScores: [0, 0],
    handNumber: 0,
    nextLeader: 0,
    result: null,
    touched: Date.now(),
  };
  rooms.set(room.id, room);
  return room;
}

function playerBySeat(room, seat) {
  return room.players.find((p) => p.seat === seat);
}

function startHand(room) {
  room.handNumber += 1;
  room.hand = new SheepsheadHand({ firstLeader: room.nextLeader });
  room.nextLeader = 1 - room.nextLeader; // alternate who leads next hand
  room.phase = 'playing';
  room.result = null;
}

function send(ws, msg) {
  if (ws && ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function nameForSeat(room, seat) {
  const p = playerBySeat(room, seat);
  return p ? p.name : null;
}

// Build the personalized view for one seat and push it to that player.
function stateFor(room, seat) {
  const hand = room.hand;
  const opp = 1 - seat;
  const base = {
    type: 'state',
    gameId: room.id,
    you: seat,
    phase: room.phase,
    yourName: nameForSeat(room, seat),
    opponentName: nameForSeat(room, opp),
    opponentConnected: playerBySeat(room, opp)?.connected ?? false,
    matchScores: { you: room.matchScores[seat], opponent: room.matchScores[opp] },
    handNumber: room.handNumber,
  };

  if (!hand) {
    return base;
  }

  const yourTurn = room.phase === 'playing' && hand.turn === seat;
  return {
    ...base,
    yourHand: sortCards(hand.handOf(seat)),
    opponentHandCount: hand.handOf(opp).length,
    legal: yourTurn ? hand.legalFor(seat) : [],
    currentTrick: hand.currentTrick,
    leader: hand.leader,
    turn: hand.turn,
    yourTurn,
    yourPoints: hand.points[seat],
    opponentPoints: hand.points[opp],
    yourTricks: hand.trickCounts[seat],
    opponentTricks: hand.trickCounts[opp],
    lastTrick: hand.lastTrick,
    result:
      room.phase === 'handover' && room.result
        ? {
            outcome:
              room.result.winner === 'tie'
                ? 'tie'
                : room.result.winner === seat
                  ? 'win'
                  : 'loss',
            yourPoints: hand.points[seat],
            opponentPoints: hand.points[opp],
          }
        : null,
  };
}

function broadcastState(room) {
  for (const p of room.players) {
    if (p.connected) send(p.ws, stateFor(room, p.seat));
  }
  room.touched = Date.now();
}

// ---------------------------------------------------------------------------
// WebSocket handling
// ---------------------------------------------------------------------------
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  // Each socket is bound to at most one room/player once it identifies itself.
  ws.ctx = { roomId: null, playerId: null };

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return send(ws, { type: 'error', message: 'Malformed message' });
    }
    handleMessage(ws, msg);
  });

  ws.on('close', () => {
    const { roomId, playerId } = ws.ctx;
    const room = roomId && rooms.get(roomId);
    if (!room) return;
    const player = room.players.find((p) => p.id === playerId);
    if (player && player.ws === ws) {
      player.connected = false;
      player.ws = null;
      broadcastState(room);
    }
  });
});

function handleMessage(ws, msg) {
  switch (msg.type) {
    case 'create':
      return onCreate(ws, msg);
    case 'join':
      return onJoin(ws, msg);
    case 'play':
      return onPlay(ws, msg);
    case 'rematch':
      return onRematch(ws);
    default:
      return send(ws, { type: 'error', message: `Unknown action: ${msg.type}` });
  }
}

function sanitizeName(name, fallback) {
  const trimmed = typeof name === 'string' ? name.trim().slice(0, 20) : '';
  return trimmed || fallback;
}

function attach(ws, room, player) {
  ws.ctx = { roomId: room.id, playerId: player.id };
  player.ws = ws;
  player.connected = true;
}

function onCreate(ws, msg) {
  const room = createRoom();
  const player = {
    id: crypto.randomUUID(),
    name: sanitizeName(msg.name, 'Player 1'),
    seat: 0,
    ws,
    connected: true,
  };
  room.players.push(player);
  attach(ws, room, player);
  send(ws, { type: 'created', gameId: room.id, playerId: player.id, seat: 0 });
  broadcastState(room);
}

function onJoin(ws, msg) {
  const room = rooms.get((msg.gameId || '').toUpperCase());
  if (!room) {
    return send(ws, { type: 'error', code: 'not_found', message: 'Game not found' });
  }

  // Reconnect: a known player resuming their seat.
  const existing = room.players.find((p) => p.id === msg.playerId);
  if (existing) {
    attach(ws, room, existing);
    send(ws, { type: 'joined', gameId: room.id, playerId: existing.id, seat: existing.seat });
    broadcastState(room);
    return;
  }

  // New player taking the open seat.
  if (room.players.length >= 2) {
    return send(ws, { type: 'error', code: 'full', message: 'This game already has two players' });
  }
  const seat = playerBySeat(room, 0) ? 1 : 0;
  const player = {
    id: crypto.randomUUID(),
    name: sanitizeName(msg.name, `Player ${seat + 1}`),
    seat,
    ws,
    connected: true,
  };
  room.players.push(player);
  attach(ws, room, player);
  send(ws, { type: 'joined', gameId: room.id, playerId: player.id, seat });

  if (room.players.length === 2 && room.phase === 'waiting') {
    startHand(room);
  }
  broadcastState(room);
}

function roomFor(ws) {
  const { roomId } = ws.ctx;
  return roomId ? rooms.get(roomId) : null;
}

function onPlay(ws, msg) {
  const room = roomFor(ws);
  if (!room || !room.hand || room.phase !== 'playing') return;
  const player = room.players.find((p) => p.id === ws.ctx.playerId);
  if (!player) return;

  try {
    const res = room.hand.play(player.seat, msg.card);
    if (res.trickComplete && room.hand.finished) {
      room.phase = 'handover';
      room.result = { winner: room.hand.winner };
      if (room.hand.winner !== 'tie') room.matchScores[room.hand.winner] += 1;
    }
  } catch (err) {
    return send(ws, { type: 'error', message: err.message });
  }
  broadcastState(room);
}

function onRematch(ws) {
  const room = roomFor(ws);
  if (!room || room.phase !== 'handover' || room.players.length < 2) return;
  startHand(room);
  broadcastState(room);
}

// ---------------------------------------------------------------------------
// Heartbeat + idle room cleanup
// ---------------------------------------------------------------------------
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);

const sweep = setInterval(() => {
  const now = Date.now();
  for (const [id, room] of rooms) {
    const anyConnected = room.players.some((p) => p.connected);
    if (!anyConnected && now - room.touched > ROOM_TTL_MS) {
      rooms.delete(id);
    }
  }
}, 60000);

wss.on('close', () => {
  clearInterval(heartbeat);
  clearInterval(sweep);
});

server.listen(PORT, () => {
  console.log(`Sheepshead server listening on http://localhost:${PORT}`);
});
