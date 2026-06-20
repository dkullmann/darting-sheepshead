import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { SheepsheadHand, sortCards, lowestValueCard } from './src/game.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = process.env.PORT || 3000;
const STATE_FILE = process.env.STATE_FILE || path.join(__dirname, '.state.json');

// Tunables / guards.
const ROOM_TTL_MS = 60 * 60 * 1000; // drop idle rooms after an hour
const MAX_ROOMS = 5000;
const BETWEEN_TRICKS_MS = 1800; // pause so both players can see a finished trick
const MAX_NAME = 20;
const MAX_CHAT = 200;
const CHAT_HISTORY = 50;
const RATE_WINDOW_MS = 10000;
const RATE_MAX = 120; // messages per window per connection (abuse guard; ~12/s)

// ---------------------------------------------------------------------------
// Static file server + health endpoint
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

  if (urlPath === '/healthz') {
    res.writeHead(200, { 'Content-Type': MIME['.json'] });
    res.end(JSON.stringify({ status: 'ok', rooms: rooms.size, uptime: process.uptime() }));
    return;
  }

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
        if (e2) res.writeHead(404).end('Not found');
        else res.writeHead(200, { 'Content-Type': MIME['.html'] }).end(shell);
      });
      return;
    }
    const type = MIME[path.extname(filePath)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type }).end(data);
  });
}

const server = http.createServer(serveStatic);

// ---------------------------------------------------------------------------
// Rooms
// ---------------------------------------------------------------------------
const rooms = new Map(); // gameId -> Room

function makeGameId() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let id;
  do {
    id = Array.from(crypto.randomBytes(6), (b) => alphabet[b % alphabet.length]).join('');
  } while (rooms.has(id));
  return id;
}

function clampInt(v, lo, hi, dflt) {
  const n = Number.parseInt(v, 10);
  if (Number.isNaN(n)) return dflt;
  return Math.min(hi, Math.max(lo, n));
}

function sanitizeConfig(raw = {}) {
  const turnTimerRaw = Number(raw.turnTimer);
  return {
    mode: raw.mode === 'draw' ? 'draw' : 'classic',
    matchTarget: clampInt(raw.matchTarget, 1, 99, 5),
    turnTimer: [30, 60].includes(turnTimerRaw) ? turnTimerRaw : 0,
    scoring: {
      schneider: !!raw.scoringSchneider,
      schwarz: !!raw.scoringSchwarz,
      lastTrick: raw.lastTrickBonus ? 10 : 0,
    },
  };
}

function createRoom(config) {
  const room = {
    id: makeGameId(),
    config: sanitizeConfig(config),
    players: [], // { id, name, seat, connected, rematchReady, ws }
    spectators: [], // { id, name, ws }
    hand: null,
    phase: 'waiting', // waiting | playing | betweenTricks | handover | matchover
    matchScores: [0, 0],
    handNumber: 0,
    nextLeader: 0,
    result: null,
    matchWinner: null,
    chat: [],
    betweenUntil: 0,
    turnDeadline: 0,
    touched: Date.now(),
    _timers: { between: null, turn: null },
  };
  rooms.set(room.id, room);
  return room;
}

const playerBySeat = (room, seat) => room.players.find((p) => p.seat === seat);
const playerByWs = (room, ws) => room.players.find((p) => p.id === ws.ctx.id);
const spectatorByWs = (room, ws) => room.spectators.find((s) => s.id === ws.ctx.id);
const roomFor = (ws) => (ws.ctx && ws.ctx.roomId ? rooms.get(ws.ctx.roomId) : null);
const bothConnected = (room) =>
  room.players.length === 2 && room.players.every((p) => p.connected);

// ---------------------------------------------------------------------------
// Timers
// ---------------------------------------------------------------------------
function clearTimers(room) {
  if (room._timers.between) clearTimeout(room._timers.between);
  if (room._timers.turn) clearTimeout(room._timers.turn);
  room._timers.between = null;
  room._timers.turn = null;
}

function scheduleTimers(room) {
  clearTimers(room);
  if (room.phase === 'betweenTricks') {
    room._timers.between = setTimeout(
      () => resumeAfterTrick(room),
      Math.max(0, room.betweenUntil - Date.now()),
    );
  } else if (room.phase === 'playing' && room.turnDeadline > 0) {
    room._timers.turn = setTimeout(
      () => onTurnTimeout(room),
      Math.max(0, room.turnDeadline - Date.now()),
    );
  }
}

function startTurnTimer(room) {
  if (room.phase === 'playing' && room.config.turnTimer > 0 && bothConnected(room)) {
    room.turnDeadline = Date.now() + room.config.turnTimer * 1000;
  } else {
    room.turnDeadline = 0;
  }
  scheduleTimers(room);
}

function onTurnTimeout(room) {
  if (room.phase !== 'playing' || !room.hand || !bothConnected(room)) return;
  const seat = room.hand.turn;
  const legal = room.hand.legalFor(seat);
  if (!legal.length) return;
  let res;
  try {
    res = room.hand.play(seat, lowestValueCard(legal));
  } catch {
    return;
  }
  afterPlay(room, res);
}

// ---------------------------------------------------------------------------
// State serialization for clients (seat-indexed)
// ---------------------------------------------------------------------------
function send(ws, msg) {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function publicSeats(room) {
  const hand = room.hand;
  return [0, 1].map((seat) => {
    const p = playerBySeat(room, seat);
    return {
      name: p ? p.name : null,
      present: !!p,
      connected: p ? p.connected : false,
      points: hand ? hand.points[seat] : 0,
      tricks: hand ? hand.trickCounts[seat] : 0,
      handCount: hand ? hand.handOf(seat).length : 0,
    };
  });
}

function handView(room, seat) {
  const hand = room.hand;
  if (!hand) return null;
  const isPlayer = seat === 0 || seat === 1;
  const yourTurn = isPlayer && room.phase === 'playing' && hand.turn === seat;
  return {
    yourCards: isPlayer ? sortCards(hand.handOf(seat)) : null,
    legal: yourTurn ? hand.legalFor(seat) : [],
    currentTrick: hand.currentTrick,
    lastTrick: hand.lastTrick,
    leader: hand.leader,
    turn: hand.turn,
    yourTurn,
    stockCount: hand.stock.length,
    drawPhase: hand.drawPhase,
    followSuitEnforced: hand.followSuitEnforced,
    history: hand.history,
    trumpPlayed: hand.trumpPlayed,
    turnDeadline: room.phase === 'playing' && room.turnDeadline ? room.turnDeadline : null,
  };
}

function stateFor(room, viewerSeat) {
  return {
    type: 'state',
    gameId: room.id,
    you: viewerSeat,
    role: viewerSeat === null ? 'spectator' : 'player',
    phase: room.phase,
    config: room.config,
    handNumber: room.handNumber,
    seats: publicSeats(room),
    spectatorCount: room.spectators.length,
    match: {
      scores: room.matchScores,
      target: room.config.matchTarget,
      winner: room.matchWinner,
    },
    hand: handView(room, viewerSeat),
    rematchReady: [
      playerBySeat(room, 0)?.rematchReady ?? false,
      playerBySeat(room, 1)?.rematchReady ?? false,
    ],
    result: room.phase === 'handover' || room.phase === 'matchover' ? room.result : null,
    betweenUntil: room.phase === 'betweenTricks' ? room.betweenUntil : null,
  };
}

function broadcastState(room) {
  for (const p of room.players) if (p.connected) send(p.ws, stateFor(room, p.seat));
  for (const s of room.spectators) send(s.ws, stateFor(room, null));
  room.touched = Date.now();
  markDirty();
}

function broadcast(room, msg) {
  for (const p of room.players) if (p.connected) send(p.ws, msg);
  for (const s of room.spectators) send(s.ws, msg);
}

// ---------------------------------------------------------------------------
// Hand lifecycle
// ---------------------------------------------------------------------------
function startHand(room) {
  room.handNumber += 1;
  room.hand = new SheepsheadHand({
    mode: room.config.mode,
    firstLeader: room.nextLeader,
    scoring: room.config.scoring,
  });
  room.nextLeader = 1 - room.nextLeader;
  room.phase = 'playing';
  room.result = null;
  for (const p of room.players) p.rematchReady = false;
  startTurnTimer(room);
}

function afterPlay(room, res) {
  if (!res.trickComplete) {
    startTurnTimer(room);
    broadcastState(room);
    return;
  }
  if (room.hand.finished) {
    finishHand(room);
    return;
  }
  // Inter-trick pause so both players register the completed trick.
  room.phase = 'betweenTricks';
  room.betweenUntil = Date.now() + BETWEEN_TRICKS_MS;
  room.turnDeadline = 0;
  scheduleTimers(room);
  broadcastState(room);
}

function resumeAfterTrick(room) {
  if (room.phase !== 'betweenTricks') return;
  room.phase = 'playing';
  startTurnTimer(room);
  broadcastState(room);
}

function finishHand(room) {
  clearTimers(room);
  const r = room.hand.result;
  room.result = r;
  if (r.winner !== 'tie') room.matchScores[r.winner] += r.gamePoints;
  for (const p of room.players) p.rematchReady = false;
  room.betweenUntil = 0;
  room.turnDeadline = 0;

  const target = room.config.matchTarget;
  if (room.matchScores[0] >= target || room.matchScores[1] >= target) {
    room.phase = 'matchover';
    room.matchWinner = room.matchScores[0] >= room.matchScores[1] ? 0 : 1;
  } else {
    room.phase = 'handover';
  }
  broadcastState(room);
}

// ---------------------------------------------------------------------------
// WebSocket handling
// ---------------------------------------------------------------------------
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 32 * 1024 });

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.ctx = { roomId: null, id: null, role: null };
  ws.msgTimes = [];
  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', (raw) => {
    // Per-connection rate limit.
    const now = Date.now();
    ws.msgTimes = ws.msgTimes.filter((t) => now - t < RATE_WINDOW_MS);
    ws.msgTimes.push(now);
    if (ws.msgTimes.length > RATE_MAX) return;

    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return send(ws, { type: 'error', message: 'Malformed message' });
    }
    handleMessage(ws, msg);
  });

  ws.on('close', () => {
    const room = roomFor(ws);
    if (!room) return;
    if (ws.ctx.role === 'player') {
      const player = playerByWs(room, ws);
      if (player && player.ws === ws) {
        player.connected = false;
        player.ws = null;
        startTurnTimer(room); // pause the clock while a seat is empty
        broadcastState(room);
      }
    } else if (ws.ctx.role === 'spectator') {
      room.spectators = room.spectators.filter((s) => s.ws !== ws);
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
      return onReady(ws);
    case 'skipTrick':
      return onSkip(ws);
    case 'leave':
      return onLeave(ws);
    case 'chat':
      return onChat(ws, msg);
    default:
      return send(ws, { type: 'error', message: `Unknown action: ${msg.type}` });
  }
}

function sanitizeName(name, fallback) {
  const trimmed = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ').slice(0, MAX_NAME) : '';
  return trimmed || fallback;
}

function bindPlayer(ws, room, player) {
  ws.ctx = { roomId: room.id, id: player.id, role: 'player' };
  player.ws = ws;
  player.connected = true;
}

function onCreate(ws, msg) {
  if (rooms.size >= MAX_ROOMS) {
    return send(ws, { type: 'error', code: 'server_full', message: 'Server is at capacity, try again later' });
  }
  const room = createRoom(msg.config);
  const player = {
    id: crypto.randomUUID(),
    name: sanitizeName(msg.name, 'Player 1'),
    seat: 0,
    connected: true,
    rematchReady: false,
    ws,
  };
  room.players.push(player);
  bindPlayer(ws, room, player);
  send(ws, { type: 'created', gameId: room.id, playerId: player.id, seat: 0, role: 'player' });
  broadcastState(room);
}

function onJoin(ws, msg) {
  const room = rooms.get((msg.gameId || '').toUpperCase());
  if (!room) return send(ws, { type: 'error', code: 'not_found', message: 'Game not found' });

  // Reconnect: known player resuming their seat.
  const existing = room.players.find((p) => p.id === msg.playerId);
  if (existing) {
    bindPlayer(ws, room, existing);
    send(ws, { type: 'joined', gameId: room.id, playerId: existing.id, seat: existing.seat, role: 'player' });
    send(ws, { type: 'chat', messages: room.chat });
    startTurnTimer(room);
    broadcastState(room);
    return;
  }

  // Reconnect: known spectator.
  const spec = room.spectators.find((s) => s.id === msg.playerId);
  if (spec) {
    spec.ws = ws;
    ws.ctx = { roomId: room.id, id: spec.id, role: 'spectator' };
    send(ws, { type: 'joined', gameId: room.id, playerId: spec.id, seat: null, role: 'spectator' });
    send(ws, { type: 'chat', messages: room.chat });
    broadcastState(room);
    return;
  }

  // New player taking an open seat.
  if (room.players.length < 2) {
    const seat = playerBySeat(room, 0) ? 1 : 0;
    const player = {
      id: crypto.randomUUID(),
      name: sanitizeName(msg.name, `Player ${seat + 1}`),
      seat,
      connected: true,
      rematchReady: false,
      ws,
    };
    room.players.push(player);
    bindPlayer(ws, room, player);
    send(ws, { type: 'joined', gameId: room.id, playerId: player.id, seat, role: 'player' });
    send(ws, { type: 'chat', messages: room.chat });
    if (room.players.length === 2 && room.phase === 'waiting') startHand(room);
    broadcastState(room);
    return;
  }

  // Otherwise: spectator.
  const spectator = {
    id: crypto.randomUUID(),
    name: sanitizeName(msg.name, `Spectator ${room.spectators.length + 1}`),
    ws,
  };
  room.spectators.push(spectator);
  ws.ctx = { roomId: room.id, id: spectator.id, role: 'spectator' };
  send(ws, { type: 'joined', gameId: room.id, playerId: spectator.id, seat: null, role: 'spectator' });
  send(ws, { type: 'chat', messages: room.chat });
  broadcastState(room);
}

function onPlay(ws, msg) {
  const room = roomFor(ws);
  if (!room || !room.hand || room.phase !== 'playing') return;
  const player = playerByWs(room, ws);
  if (!player) return; // spectators cannot play
  let res;
  try {
    res = room.hand.play(player.seat, msg.card);
  } catch (err) {
    return send(ws, { type: 'error', message: err.message });
  }
  afterPlay(room, res);
}

function onSkip(ws) {
  const room = roomFor(ws);
  if (!room || room.phase !== 'betweenTricks') return;
  if (!playerByWs(room, ws)) return;
  resumeAfterTrick(room);
}

function onReady(ws) {
  const room = roomFor(ws);
  if (!room || (room.phase !== 'handover' && room.phase !== 'matchover')) return;
  const player = playerByWs(room, ws);
  if (!player) return;
  player.rematchReady = true;

  if (room.players.length === 2 && room.players.every((p) => p.rematchReady)) {
    if (room.phase === 'matchover') {
      room.matchScores = [0, 0];
      room.matchWinner = null;
      room.handNumber = 0;
      room.nextLeader = 0;
    }
    startHand(room);
  }
  broadcastState(room);
}

function onLeave(ws) {
  const room = roomFor(ws);
  if (!room) return;
  const player = playerByWs(room, ws);
  if (player) {
    room.players = room.players.filter((p) => p !== player);
    clearTimers(room);
    room.hand = null;
    room.phase = 'waiting';
    room.result = null;
    room.matchScores = [0, 0];
    room.matchWinner = null;
    room.handNumber = 0;
    room.nextLeader = 0;
    ws.ctx = { roomId: null, id: null, role: null };
    pushSystemChat(room, `${player.name} left the game`);
    broadcastState(room);
    if (room.players.length === 0 && room.spectators.length === 0) {
      clearTimers(room);
      rooms.delete(room.id);
      markDirty();
    }
  } else {
    room.spectators = room.spectators.filter((s) => s.ws !== ws);
    ws.ctx = { roomId: null, id: null, role: null };
    broadcastState(room);
  }
}

function pushSystemChat(room, text) {
  const entry = { id: crypto.randomUUID(), seat: null, name: null, system: true, text, ts: Date.now() };
  room.chat.push(entry);
  if (room.chat.length > CHAT_HISTORY) room.chat.shift();
  broadcast(room, { type: 'chatAppend', message: entry });
}

function onChat(ws, msg) {
  const room = roomFor(ws);
  if (!room) return;
  const text = typeof msg.text === 'string' ? msg.text.replace(/[\u0000-\u001f]/g, '').trim().slice(0, MAX_CHAT) : '';
  if (!text) return;
  const player = playerByWs(room, ws);
  const spec = player ? null : spectatorByWs(room, ws);
  const who = player || spec;
  if (!who) return;
  const entry = {
    id: crypto.randomUUID(),
    seat: player ? player.seat : null,
    name: who.name,
    system: false,
    text,
    ts: Date.now(),
  };
  room.chat.push(entry);
  if (room.chat.length > CHAT_HISTORY) room.chat.shift();
  broadcast(room, { type: 'chatAppend', message: entry });
  markDirty();
}

// ---------------------------------------------------------------------------
// Persistence (single-instance snapshot to disk)
// ---------------------------------------------------------------------------
function serializeHand(hand) {
  return {
    mode: hand.mode,
    scoring: hand.scoring,
    hands: hand.hands,
    stock: hand.stock,
    taken: hand.taken,
    points: hand.points,
    trickCounts: hand.trickCounts,
    currentTrick: hand.currentTrick,
    history: hand.history,
    trumpPlayed: hand.trumpPlayed,
    lastTrick: hand.lastTrick,
    leader: hand.leader,
    turn: hand.turn,
    tricksPlayed: hand.tricksPlayed,
    finished: hand.finished,
    winner: hand.winner,
    result: hand.result,
  };
}

function deserializeHand(data) {
  return Object.assign(Object.create(SheepsheadHand.prototype), data);
}

function serializeRoom(room) {
  return {
    id: room.id,
    config: room.config,
    players: room.players.map((p) => ({ id: p.id, name: p.name, seat: p.seat, rematchReady: p.rematchReady })),
    hand: room.hand ? serializeHand(room.hand) : null,
    phase: room.phase === 'betweenTricks' ? 'playing' : room.phase,
    matchScores: room.matchScores,
    handNumber: room.handNumber,
    nextLeader: room.nextLeader,
    result: room.result,
    matchWinner: room.matchWinner,
    chat: room.chat,
    touched: room.touched,
  };
}

let saveTimer = null;
function markDirty() {
  if (saveTimer) return;
  saveTimer = setTimeout(saveNow, 1000);
}

function saveNow() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  try {
    const data = JSON.stringify({ rooms: [...rooms.values()].map(serializeRoom) });
    fs.writeFileSync(STATE_FILE, data);
  } catch (err) {
    console.error('State save failed:', err.message);
  }
}

function loadState() {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return; // no snapshot yet
  }
  for (const r of data.rooms || []) {
    const room = {
      ...r,
      players: r.players.map((p) => ({ ...p, connected: false, ws: null })),
      spectators: [],
      hand: r.hand ? deserializeHand(r.hand) : null,
      betweenUntil: 0,
      turnDeadline: 0,
      _timers: { between: null, turn: null },
    };
    rooms.set(room.id, room);
    if (room.phase === 'playing') startTurnTimer(room);
  }
  console.log(`Restored ${rooms.size} room(s) from ${STATE_FILE}`);
}

// ---------------------------------------------------------------------------
// Heartbeat + idle cleanup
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
heartbeat.unref();

const sweep = setInterval(() => {
  const now = Date.now();
  for (const [id, room] of rooms) {
    const anyone = room.players.some((p) => p.connected) || room.spectators.length > 0;
    if (!anyone && now - room.touched > ROOM_TTL_MS) {
      clearTimers(room);
      rooms.delete(id);
      markDirty();
    }
  }
}, 60000);
sweep.unref();

function shutdown() {
  saveNow();
  clearInterval(heartbeat);
  clearInterval(sweep);
  for (const room of rooms.values()) clearTimers(room);
  wss.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// Auto-start only when run directly (`node server.js`), not when imported by tests.
const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  loadState();
  server.listen(PORT, () => {
    console.log(`Sheepshead server listening on http://localhost:${PORT}`);
  });
}

export { server, wss, rooms, loadState, saveNow, STATE_FILE };
