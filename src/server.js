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

// Handles one message from a browser. Bad input gets a 'rejected' reply,
// never an exception.
function handleMessage(game, ws, raw, isBinary) {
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
  if (result.ok) send(ws, { type: 'placed', ...result.placement });
  else send(ws, { type: 'rejected', reason: result.reason, x, y });
}

// Starts HTTP + WebSocket on one port. port 0 picks a free port (tests).
function startServer({ port = 3000, dbPath = DEFAULT_DB } = {}) {
  const store = openStore(dbPath);
  const game = createGame({ store });
  const app = createApp();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });

  wss.on('connection', (ws) => {
    // Temporary per-connection id; a cookie-based id comes with cooldowns.
    ws.userId = crypto.randomUUID();
    ws.on('message', (raw, isBinary) => handleMessage(game, ws, raw, isBinary));
    ws.send(game.snapshot()); // first message: the whole board, binary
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
