# 🐑 Sheepshead — Two-Player

A web-based, real-time, two-player version of the classic trick-taking card game
**Sheepshead**. Create a game, send the link (or QR code) to a friend, and play
head-to-head in the browser — no accounts, no install, no build step.

## Run it

```bash
npm install
npm start
```

Then open <http://localhost:3000>. Click **Create game**, copy the link (or let
your opponent scan the QR code), and send it over. As soon as they open the link
the hand is dealt and you start playing. Set `PORT` to use a different port.

## How to play

- Standard 32-card Sheepshead deck (7–A in clubs, spades, hearts, diamonds).
- **Trump** (strongest → weakest): `Q♣ Q♠ Q♥ Q♦ · J♣ J♠ J♥ J♦ · A♦ 10♦ K♦ 9♦ 8♦ 7♦`
  — every queen, every jack, and every diamond is trump (14 cards).
- **Fail suits** are clubs, spades and hearts (minus their queens/jacks),
  ranked `A 10 K 9 8 7`.
- **Follow the led suit** when you can — the UI only lights up legal cards.
- The **highest trump** wins a trick; otherwise the **highest card of the led
  suit**. Card points: `A=11, 10=10, K=4, Q=3, J=2, 9/8/7=0` (120 in the deck).
  Whoever takes **more than 60** wins the hand.

### Game modes & options (set when you create a game)

- **Classic** — 16 cards each, follow-suit throughout (16 tricks).
- **Draw** — 10 cards each plus a 12-card stock. While the stock has cards you
  may play anything; after each trick the winner then loser draws one. Once the
  stock is empty, follow-suit applies for the last 10 tricks.
- **Match length** — play a match to *first to N* (default 5).
- **Scoring add-ons** — Schneider (2 pts for 90+), Schwarz (3 pts for all
  tricks), and an optional +10 for the last trick.
- **Turn timer** — optional 30s/60s clock; on timeout the lowest-value legal
  card is auto-played.

### Convenience features

- **Real-time sync** over WebSockets with a brief "trick won" pause between
  tricks (skippable with **Continue ▶**).
- **Reconnect-safe**: your seat is remembered across reloads/disconnects. Use
  **📱 Move device** to copy a resume link and continue on your phone.
- **Mutual rematch**: a new hand starts only once *both* players click Play again.
- **Trick log + trump tracker**, in-game **chat & emotes**, **progress bars**,
  **sound effects**, and a **settings** panel (sound, turn alerts, confirm-on-play,
  reduced motion, card-back style).
- **Spectators**: anyone opening the link after both seats are filled watches
  live (without seeing either hand).
- **Accessible**: cards are real buttons with ARIA labels and keyboard support;
  turn/trick changes are announced to screen readers.

## Project layout

| Path | What it is |
| --- | --- |
| `server.js` | HTTP static server + WebSocket game server: rooms, join-by-link, spectators, reconnect, inter-trick pacing, turn timer, chat, disk persistence, `/healthz`, graceful shutdown, abuse guards. |
| `src/game.js` | Pure rules engine: deck, trump order, dealing, legal moves, trick resolution, draw mode, scoring (schneider/schwarz/last-trick). |
| `public/index.html`, `public/style.css` | App shell and styles. |
| `public/js/` | ES-module front end: `main` (glue), `net` (socket/session), `render`, `ui`, `cards`, `settings`, `sound`, `qr` (dependency-free QR encoder). |
| `test/` | `game.test.js` (rules), `server.test.js` (WebSocket protocol), `qr.test.js` (QR encoder). |
| `scripts/e2e.mjs` | Manual smoke test that drives two clients through a full match. |

## Notes on persistence & deployment

Game state lives in memory and is snapshotted to `.state.json` so a restart
keeps in-progress games (and players reconnect with their saved seat). This is a
**single-instance** design — run one instance and do not enable multi-replica
autoscaling (a shared store like Redis would be needed for that). `GET /healthz`
returns a small JSON status for load-balancer checks.

## Tests

```bash
npm test                 # rules engine + protocol + QR encoder
node scripts/e2e.mjs     # with the server running: simulate a full two-player match
MODE=draw node scripts/e2e.mjs   # same, in Draw mode
```
