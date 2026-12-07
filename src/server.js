const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');
const { WebSocketServer } = require('ws');
const { openStore } = require('./store');
const { createGame } = require('./game');
const Board = require('../public/board');
const { createStats } = require('./stats');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const DEFAULT_DB = path.join(__dirname, '..', 'data', 'placeboard.db');

function createApp() {
  const app = express();
  app.use(express.static(PUBLIC_DIR));
  return app;
}

function send(ws, msg) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

const ONLINE_BATCH_MS = 100;

// Pixels are sent to everyone in batches: one message per PIXEL_BATCH_MS
// instead of one per pixel per page. With 200 pages and 600 pixels a second,
// that's 4,000 sends a second instead of 120,000.
const PIXEL_BATCH_MS = 50;

// A client this far behind is dropped; it reconnects and gets a fresh board.
const MAX_BUFFERED_BYTES = 1024 * 1024;

// Sends one message to every open connection (the sender included).
// A page that has fallen far behind is dropped, but only once its board has
// been sent: the board itself can be hundreds of KB waiting to go out.
function broadcast(wss, msg) {
  const data = JSON.stringify(msg);
  for (const ws of wss.clients) {
    if (ws.readyState !== ws.OPEN) continue;
    if (ws.boardSent && ws.bufferedAmount > MAX_BUFFERED_BYTES) ws.terminate();
    else ws.send(data);
  }
}

// Handles one message from a browser. Bad input gets a 'rejected' reply,
// never an exception. A successful placement is acknowledged to the sender
// at once ('placed') and queued for everyone, sender included ('pixels').
function handleMessage({ game, stats, queuePixel }, ws, raw, isBinary) {
  let msg;
  try {
    if (isBinary) throw new Error('binary');
    msg = JSON.parse(raw.toString());
  } catch {
    return send(ws, { type: 'rejected', reason: 'bad-message' });
  }
  if (!msg || msg.type !== 'place') return send(ws, { type: 'rejected', reason: 'bad-message' });

  const { x, y, color } = msg;
  const result = game.place(ws.userId, x, y, color);
  if (!result.ok) return send(ws, { type: 'rejected', reason: result.reason, x, y });
  if (stats) stats.countPlacement();
  send(ws, { type: 'placed', ...result.placement });
  queuePixel(result.placement);
}

// Starts HTTP + WebSocket on one port. port 0 picks a free port (tests).
function startServer({ port = 3000, dbPath = DEFAULT_DB, size = Board.SIZE, withStats = false } = {}) {
  if (!Number.isInteger(size) || size < 16 || size > 4096) throw new Error(`board size must be 16 to 4096, got ${size}`);
  const store = openStore(dbPath);
  const game = createGame({ store, size });
  const app = createApp();
  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 1024,
    // No per-message compression: the board is compressed once per visitor
    // ourselves (snapshot.js), and small pixel messages aren't worth it.
    perMessageDeflate: false,
  });
  const stats = withStats ? createStats() : null;
  if (stats) app.get('/api/stats', (req, res) => res.json(stats.read(wss.clients.size)));

  // How many pages are connected, sent to everyone when it changes. Joins and
  // leaves that land close together (a crowd arriving) share one message.
  let onlineTimer = null;
  let lastOnline = -1;
  const scheduleOnlineCount = () => {
    if (onlineTimer) return;
    onlineTimer = setTimeout(() => {
      onlineTimer = null;
      const count = wss.clients.size;
      if (count !== lastOnline) {
        lastOnline = count;
        broadcast(wss, { type: 'online', count });
      }
    }, ONLINE_BATCH_MS);
    onlineTimer.unref();
  };

  // Pixels waiting for the next batch, flat: x, y, color, x, y, color, ...
  // A page that connects mid-batch gets these pixels in its board and again in
  // the batch; replaying them in order ends in the same state, so that's safe.
  let pending = [];
  let pixelTimer = null;
  const flushPixels = () => {
    pixelTimer = null;
    if (pending.length === 0) return;
    const p = pending;
    pending = [];
    broadcast(wss, { type: 'pixels', p });
  };
  const queuePixel = ({ x, y, color }) => {
    pending.push(x, y, color);
    if (!pixelTimer) pixelTimer = setTimeout(flushPixels, PIXEL_BATCH_MS);
  };
  const ctx = { game, stats, queuePixel };

  wss.on('connection', (ws) => {
    // Temporary per-connection id; a cookie-based id comes with cooldowns.
    ws.userId = crypto.randomUUID();
    ws.on('message', (raw, isBinary) => handleMessage(ctx, ws, raw, isBinary));
    ws.on('close', scheduleOnlineCount);
    // First the board's size, then the whole board, binary (packed and
    // compressed, see snapshot.js). Placements are
    // synchronous, so every later pixel reaches this socket after the
    // snapshot, none missed.
    send(ws, { type: 'board', size });
    ws.send(game.encodedSnapshot(), () => { ws.boardSent = true; });
    // A new page needs the count even if it hasn't changed since the last send.
    send(ws, { type: 'online', count: wss.clients.size });
    scheduleOnlineCount();
  });

  server.on('close', () => {
    clearTimeout(pixelTimer);
    store.close();
  });

  return new Promise((resolve) => {
    server.listen(port, () => resolve({ server, wss, game, close: () => closeAll(server, wss) }));
  });
}

function closeAll(server, wss) {
  for (const ws of wss.clients) ws.terminate();
  wss.close();
  return new Promise((resolve) => {
    server.close(resolve); // 'close' also closes the database
    server.closeAllConnections(); // don't wait on idle keep-alive connections
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const dbPath = process.env.DB_PATH || DEFAULT_DB;
  const size = process.env.BOARD_SIZE ? Number(process.env.BOARD_SIZE) : Board.SIZE;
  const withStats = process.env.PLACEBOARD_STATS === '1';
  startServer({ port, dbPath, size, withStats }).then(({ server, close }) => {
    console.log(`Placeboard running at http://localhost:${server.address().port} (${size}x${size} board)`);
    const stop = () => close().then(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });
}

module.exports = { createApp, startServer };
