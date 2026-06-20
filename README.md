# 🐑 Sheepshead — Two-Player

A web-based, real-time, two-player version of the classic trick-taking card game
**Sheepshead**. Create a game, send the link to a friend, and play head-to-head
in the browser — no accounts, no install.

## Run it

```bash
npm install
npm start
```

Then open <http://localhost:3000>. Click **Create game**, copy the link it shows
you, and send it to your opponent. As soon as they open the link the hand is
dealt and you start playing. Set `PORT` to use a different port.

## How to play (this two-handed variant)

- Standard 32-card Sheepshead deck (7–A in clubs, spades, hearts, diamonds).
- Each player is dealt **16 cards**; you play **16 tricks**.
- **Trump** (strongest → weakest): `Q♣ Q♠ Q♥ Q♦ · J♣ J♠ J♥ J♦ · A♦ 10♦ K♦ 9♦ 8♦ 7♦`.
  In other words, **every queen, every jack, and every diamond is trump** (14 cards).
- **Fail suits** are clubs, spades and hearts (minus their queens/jacks),
  ranked `A 10 K 9 8 7`.
- You must **follow the led suit** when you can — if trump is led you must play
  trump; if a fail suit is led you must follow it. The UI only lights up the
  cards you may legally play.
- The **highest trump** wins a trick; if no trump was played, the **highest card
  of the led suit** wins. Card points: `A=11, 10=10, K=4, Q=3, J=2, 9/8/7=0`
  (120 in the deck). Whoever takes **more than 60** wins the hand.
- After each hand either player can hit **Play again**; the lead alternates and
  the match score is kept.

Reload-safe: your seat is remembered, so refreshing or a brief disconnect
reconnects you to the same game.

## Project layout

| Path | What it is |
| --- | --- |
| `server.js` | HTTP static server + WebSocket game server (rooms, join-by-link, reconnect). |
| `src/game.js` | Pure game logic: deck, trump order, dealing, legal moves, trick resolution, scoring. |
| `public/` | Front end (`index.html`, `style.css`, `app.js`). |
| `test/game.test.js` | Unit tests for the game logic (`npm test`). |
| `scripts/e2e.mjs` | Manual end-to-end check that drives two WebSocket clients through a full match. |

## Tests

```bash
npm test            # unit tests for the rules engine
node scripts/e2e.mjs  # with the server running: simulate two players, two full hands
```
