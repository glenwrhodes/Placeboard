const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');
const { WebSocketServer } = require('ws');
const { openStore } = require('./store');
const { createGame } = require('./game');
const { promisify } = require('node:util');
const zlib = require('node:zlib');

const gzip = promisify(zlib.gzip);
const Board = require('../public/board');
const { createStats } = require('./stats');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const DEFAULT_DB = path.join(__dirname, '..', 'data', 'placeboard.db');

// Each browser gets a random visitor id in a cookie on its first visit; the
// WebSocket sends it back, and cooldowns belong to that id. So two tabs in one
// browser share a cooldown, and reloading the page doesn't skip it.
const ID_COOKIE = 'pb_id';
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;

const COOLDOWN_SECONDS = 5;

// The visitor id from a Cookie header, or null if missing or malformed.
function readVisitorId(cookieHeader) {
  for (const part of (cookieHeader || '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0 || part.slice(0, eq).trim() !== ID_COOKIE) continue;
    const id = part.slice(eq + 1).trim();
    return ID_PATTERN.test(id) ? id : null;
  }
  return null;
}

function createApp() {
  const app = express();
  app.use((req, res, next) => {
    if (!readVisitorId(req.headers.cookie)) {
      res.cookie(ID_COOKIE, crypto.randomUUID(), { httpOnly: true, sameSite: 'lax', maxAge: ID_MAX_AGE_MS, path: '/' });
    }
    next();
  });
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
  if (!result.ok) {
    const reply = { type: 'rejected', reason: result.reason, x, y };
    if (result.reason === 'cooldown') reply.waitMs = result.waitMs;
    return send(ws, reply);
  }
  if (stats) stats.countPlacement();
  // waitMs: how long until this visitor may place again.
  send(ws, { type: 'placed', ...result.placement, waitMs: result.waitMs });
  queuePixel(result.placement);
}

// A gzipped history reused this long, however many pixels came since: the
// timelapse ends by going back to the live board anyway. So a crowd pressing
// Timelapse costs one compression every few seconds, not one each.
const HISTORY_REUSE_MS = 5000;

// Returns historyGzip(): a promise of the gzipped history. The copy out of the
// log is ~10 ms on the main thread; the gzip itself (~600 ms for 2 million
// placements) runs on libuv's thread pool, so pixels keep flowing meanwhile.
// Requests that arrive during a compression share its result.
function createHistoryGzip(log, reuseMs = HISTORY_REUSE_MS) {
  let cached = null; // { count, at, body }
  let pending = null;
  return function historyGzip() {
    if (cached && (cached.count === log.count || Date.now() - cached.at < reuseMs)) {
      return Promise.resolve(cached.body);
    }
    if (!pending) {
      const count = log.count;
      pending = gzip(log.encode(), { level: 1 })
        .then((body) => {
          cached = { count, at: Date.now(), body };
          return body;
        })
        .finally(() => { pending = null; });
    }
    return pending;
  };
}

// Starts HTTP + WebSocket on one port. port 0 picks a free port (tests).
// cooldownSeconds: wait between one visitor's pixels; 0 turns it off.
// historyReuseMs: how long a gzipped history is reused (tests set 0).
function startServer({
  port = 3000, dbPath = DEFAULT_DB, size = Board.SIZE, withStats = false, cooldownSeconds = COOLDOWN_SECONDS,
  historyReuseMs = HISTORY_REUSE_MS,
} = {}) {
  if (!Number.isInteger(size) || size < 16 || size > 4096) throw new Error(`board size must be 16 to 4096, got ${size}`);
  if (!(cooldownSeconds >= 0 && cooldownSeconds <= 86400)) {
    throw new Error(`cooldown must be 0 to 86400 seconds, got ${cooldownSeconds}`);
  }
  const store = openStore(dbPath);
  const game = createGame({ store, size, cooldownMs: Math.round(cooldownSeconds * 1000) });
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

  // Every placement so far, for the timelapse (format in public/history.js),
  // gzipped so browsers and fetch() unpack it on their own.
  const historyGzip = createHistoryGzip(game.history, historyReuseMs);
  app.get('/api/history', async (req, res) => {
    const body = await historyGzip();
    res.set({
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'gzip',
      'Content-Length': String(body.length),
      'Cache-Control': 'no-store',
    });
    // end(), not send(): send() hashes the whole body for an ETag, ~15 ms of
    // the main thread per request for 7 MB, and no-store makes it useless.
    res.end(body);
  });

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

  wss.on('connection', (ws, req) => {
    // The visitor id from the page's cookie. A client without one (a script
    // that never loaded the page) gets an id for this connection only.
    ws.userId = readVisitorId(req.headers.cookie) || crypto.randomUUID();
    ws.on('message', (raw, isBinary) => handleMessage(ctx, ws, raw, isBinary));
    ws.on('close', scheduleOnlineCount);
    // First the board's size, then the whole board, binary (packed and
    // compressed, see snapshot.js). Placements are
    // synchronous, so every later pixel reaches this socket after the
    // snapshot, none missed.
    send(ws, { type: 'board', size });
    // This visitor's cooldown as it stands, so a reload picks the countdown up
    // where it was. cooldownMs 0 means there is no cooldown at all. Sent before
    // the board, so it's known by the time the board is.
    send(ws, { type: 'cooldown', waitMs: game.waitMs(ws.userId), cooldownMs: game.cooldownMs });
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
  const cooldownSeconds = process.env.COOLDOWN_SECONDS ? Number(process.env.COOLDOWN_SECONDS) : COOLDOWN_SECONDS;
  startServer({ port, dbPath, size, withStats, cooldownSeconds }).then(({ server, game, close }) => {
    console.log(`Placeboard running at http://localhost:${server.address().port} (${size}x${size} board, ${cooldownSeconds}s cooldown)`);
    const waiting = game.waitingCount();
    if (waiting > 0) console.log(`${waiting} visitors still cooling down from before the restart`);
    const stop = () => close().then(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
  });
}

module.exports = { createApp, startServer, readVisitorId };
