const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');
const { WebSocketServer } = require('ws');
const { openStore } = require('./store');
const { createGame } = require('./game');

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

// A client this far behind is dropped; it reconnects and gets a fresh board.
const MAX_BUFFERED_BYTES = 1024 * 1024;

// Sends one message to every open connection (the sender included).
function broadcast(wss, msg) {
  const data = JSON.stringify(msg);
  for (const ws of wss.clients) {
    if (ws.readyState !== ws.OPEN) continue;
    if (ws.bufferedAmount > MAX_BUFFERED_BYTES) ws.terminate();
    else ws.send(data);
  }
}

// Handles one message from a browser. Bad input gets a 'rejected' reply,
// never an exception. A successful placement is acknowledged to the sender
// ('placed') and sent to everyone, sender included ('pixel').
function handleMessage(game, wss, ws, raw, isBinary) {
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
  send(ws, { type: 'placed', ...result.placement });
  broadcast(wss, { type: 'pixel', ...result.placement });
}

// Starts HTTP + WebSocket on one port. port 0 picks a free port (tests).
function startServer({ port = 3000, dbPath = DEFAULT_DB } = {}) {
  const store = openStore(dbPath);
  const game = createGame({ store });
  const app = createApp();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });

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

  wss.on('connection', (ws) => {
    // Temporary per-connection id; a cookie-based id comes with cooldowns.
    ws.userId = crypto.randomUUID();
    ws.on('message', (raw, isBinary) => handleMessage(game, wss, ws, raw, isBinary));
    ws.on('close', scheduleOnlineCount);
    // First message: the whole board, binary. Placements are synchronous, so
    // every later pixel reaches this socket after the snapshot, none missed.
    ws.send(game.snapshot());
    // A new page needs the count even if it hasn't changed since the last send.
    send(ws, { type: 'online', count: wss.clients.size });
    scheduleOnlineCount();
  });

  server.on('close', () => store.close());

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
  startServer({ port, dbPath }).then(({ server, close }) => {
    console.log(`Placeboard running at http://localhost:${server.address().port}`);
    const stop = () => close().then(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });
}

module.exports = { createApp, startServer };
