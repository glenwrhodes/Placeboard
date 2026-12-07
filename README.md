# Placeboard

A giant shared pixel canvas. Everyone who opens the page sees the same
1024×1024 board, picks one of 16 colours and places pixels, and every pixel
shows up on every other open page straight away. Zoom in with the mouse wheel
until each square is big, drag to move around, and click to paint.

Built with Node, Express, WebSockets (`ws`) and SQLite (`better-sqlite3`), and
a plain HTML/CSS/JS front end with no build step.

## Run it

You need **Node.js 22 or newer**.

```sh
npm install
npm start
```

Then open <http://localhost:3000>. Pixels are saved in `data/placeboard.db`,
so they survive reloads and server restarts.

- **Wheel:** zoom in and out around the cursor
- **Drag:** move the board
- **Click:** paint the square under the cursor in the selected colour (a press
  that moves more than a few pixels is a drag, not a click)

After placing a pixel you wait 5 seconds before the next one. The pill above
the palette counts it down ("Next pixel in 4s", then "Ready"), and the outline
under the cursor goes faint until then; a click during the wait just shakes
the pill. The wait belongs to your browser, not the tab: the page gives each
browser a random id in a cookie (`pb_id`), so other tabs and reloads wait too,
and a reloaded page carries on the countdown where it was. Waits survive a
server restart as well: they're rebuilt from the saved placements.

**▶ Timelapse** (top left) replays the board's whole history from a blank
canvas: every pixel anyone ever placed, in order, at an even pace, in about
20 seconds at 1×. A player at the bottom has play/pause, a scrub bar you can
drag anywhere (backwards too), speeds from ½× to 4×, and the date and time of
the frame on screen. It stops on the last frame. **■ Back to live** or **Esc**
returns to the live board, which kept up with new pixels meanwhile; **Space**
pauses and plays.

**Heatmap** (next to it) is a debug view: each square coloured by how many
times it has been painted, from near-black (never) through purple and orange
to pale yellow (the busiest square), on a log scale so a few very busy squares
don't wash out the rest. It shows where the crowd fought over the canvas. New
pixels keep adding to it while it's on, the x,y pill shows the count under the
cursor, and clicks don't paint. Click it again or press **Esc** to go back.

The outline under the cursor shows the square you're about to paint, with its
x,y in the bottom-left corner. The top-right shows how many people are on the
board right now.

## Bots

To see a crowd, start the server, then in a second terminal:

```sh
npm run bots 20
```

Each bot is a visitor of its own: it connects over the same WebSocket a
browser uses, with its own `pb_id` cookie, and draws a wandering line in its
own colour. Bots obey the cooldown like anyone else: after each pixel a bot
waits until the server says it may place again, so none are rejected. At the
default 5 seconds, 20 bots place 4 pixels a second between them and 200 bots
place 40. Stop them with Ctrl+C.

| Option | Default | |
| --- | --- | --- |
| `20` (a number) | 10 | How many bots, 1 to 500 |
| `--rate 5` | 3 | Top speed, pixels per second per bot (the cooldown usually sets the pace) |
| `--seconds 30` | until Ctrl+C | Stop after this long |
| `--seed 42` | random | Same lines every run |
| `--url ws://host:port/ws` | `ws://localhost:$PORT/ws` | Server to connect to |

Options after the count need `--` so npm passes them on:
`npm run bots -- 200 --seconds 60`.

To load-test, turn the cooldown off so `--rate` sets the pace:
`COOLDOWN_SECONDS=0 npm start`, then `npm run bots 200` is about 600 pixels a
second, which a 1024 board copes with on one ordinary PC.

## Settings

Set these as environment variables before `npm start`.

| Setting | Default | |
| --- | --- | --- |
| `PORT` | `3000` | Port for the page and the WebSocket |
| `BOARD_SIZE` | `1024` | Board width and height in squares, 16 to 4096 |
| `DB_PATH` | `data/placeboard.db` | SQLite file for the saved pixels |
| `COOLDOWN_SECONDS` | `5` | Wait between one visitor's pixels; `0` turns it off |
| `PLACEBOARD_STATS` | off | `1` adds `GET /api/stats` (load numbers, for development) |

For example, in a POSIX shell: `BOARD_SIZE=256 PORT=4000 npm start`. In
PowerShell: `$env:BOARD_SIZE=256; npm start`.

To start again with a blank board, stop the server and delete the `data`
folder. Changing `BOARD_SIZE` keeps the saved pixels that still fit.

## Tests

```sh
npm test
```

Runs the unit and server tests with Node's built-in test runner. They start
real servers on free ports with throwaway databases, so nothing else needs to
be running.

```sh
npx playwright install chromium   # once
npm run check                     # all browser checks
npm run check -- player heatmap   # just some
```

Runs the browser checks in `tools/check-*.js` one after another: each starts
the real server on port 3123 with a throwaway database, drives headless
Chromium with Playwright, and saves screenshots in `shots/`. They cover
painting, live sync, zoom, hover, a crowd of bots, the cooldown, the
timelapse and its player (on 2 million placements), and the heatmap. About
five minutes in all. With `CI` set, the speed limits in them (how fast a
scrub seek must be, and so on) get four times the room; what they check for
correctness stays exact.

Both run on GitHub Actions on every push (`.github/workflows/ci.yml`), as two
jobs on Ubuntu side by side; the browser job keeps its screenshots as an
artifact, pass or fail. It's a check only: nothing is released.

`tools/measure.js` (load) and `tools/measure-history.js` (what a timelapse
download costs everyone else) are measurements, not checks, and stay out of
CI.

## How it works

- Every placement is appended to one SQLite table. At start-up the server
  rebuilds the board from it (2 million placements take about a second) and
  then keeps the board in memory.
- `GET /api/history` is every placement, oldest first, for the timelapse:
  4 bytes per square (x, y, colour) and 4 for its time, gzipped. The format is
  in `public/history.js`, which the page and the tests share. The server keeps
  it in memory (8 bytes a placement, filled by the same start-up pass that
  rebuilds the board), gzips it on a background thread, and reuses the result
  for 5 seconds. So a history download doesn't hold up anyone's pixels: with
  2 million placements, a request delays other visitors by about 15 ms, and
  ten at once by about 40 ms (`node tools/measure-history.js`).
- The page keeps the replayed board plus up to 32 snapshots of it along the
  way (4 bits a square, 16 MB for a 1024 board). Jumping anywhere restores the
  nearest snapshot and replays at most 1/32 of the history, so with 2 million
  placements a scrub step takes about 6 ms (`public/timeline.js`).
- A new page connects to `/ws` and first gets the board's size and its
  visitor's cooldown (`waitMs` left, `cooldownMs` in total), then the whole
  board, packed 4 bits per square and compressed (about 2 KB for a blank
  board, at most 512 KB).
- A click sends `{ type: "place", x, y, color }`. The server checks it
  (square, colour, cooldown), saves it, confirms it to the sender with
  `waitMs` until the next pixel is allowed, and sends new pixels to every page
  in batches every 50 ms. A click during the cooldown gets
  `{ type: "rejected", reason: "cooldown", waitMs }`.

| Folder | What's in it |
| --- | --- |
| `src/` | Server: `server.js` (HTTP + WebSocket), `game.js` (board), `store.js` (SQLite), `snapshot.js`, `walker.js` (bot lines), `stats.js` |
| `public/` | The page: `index.html`, `style.css`, `app.js`, and `board.js` / `view.js` / `history.js` / `timeline.js` / `heatmap.js`, which the server and tests share |
| `scripts/bots.js` | `npm run bots` |
| `test/` | `npm test` |
| `tools/` | Browser checks and measurements for development |

## Browsers

Any current Chrome, Edge, Firefox or Safari (Safari 16.4 or newer: the page
uses `DecompressionStream` to unpack the board).

## Copyright

© 2026 Tiny Moosh Games Inc. All rights reserved.
