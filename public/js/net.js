// WebSocket connection with session persistence and auto-reconnect/resume.

const SESSION_KEY = 'sheepshead.session';
export const NAME_KEY = 'sheepshead.name';

export function loadSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY)) || {};
  } catch {
    return {};
  }
}
export function saveSession(s) {
  localStorage.setItem(SESSION_KEY, JSON.stringify(s));
}
export function clearSession() {
  localStorage.removeItem(SESSION_KEY);
}

function wsUrl() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/ws`;
}

// Creates a connection manager. `onMessage(msg)` receives every server message;
// `onStatus(status)` receives 'open' | 'closed' | 'reconnecting'.
export function createConnection({ onMessage, onStatus }) {
  let ws = null;
  let intent = null; // the message to (re)send on open
  let identity = { gameId: null, playerId: null };
  let reconnectTimer = null;
  let manualClose = false;

  function open() {
    ws = new WebSocket(wsUrl());
    ws.onopen = () => {
      onStatus('open');
      if (intent) raw(intent);
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'created' || msg.type === 'joined') {
        identity = { gameId: msg.gameId, playerId: msg.playerId };
        saveSession(identity);
        // Future reconnects resume this seat.
        intent = { type: 'join', gameId: msg.gameId, playerId: msg.playerId };
      }
      onMessage(msg);
    };
    ws.onclose = () => {
      if (manualClose) return;
      onStatus('closed');
      if (identity.playerId && identity.gameId) {
        onStatus('reconnecting');
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(open, 1500);
      }
    };
    ws.onerror = () => ws.close();
  }

  function raw(msg) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  return {
    // Begin with an initial intent (create / join / resume).
    start(initialIntent) {
      intent = initialIntent;
      manualClose = false;
      if (ws && ws.readyState === WebSocket.OPEN) raw(intent);
      else open();
    },
    send(msg) {
      raw(msg);
    },
    // Re-open the socket if it died while the tab was backgrounded/frozen.
    ensureConnected() {
      if (!intent) return;
      if (!ws || ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) {
        open();
      }
    },
    // Forget the current game (used by Leave / New game).
    reset() {
      manualClose = true;
      intent = null;
      identity = { gameId: null, playerId: null };
      clearSession();
      clearTimeout(reconnectTimer);
      if (ws) ws.close();
    },
    getIdentity: () => identity,
  };
}
