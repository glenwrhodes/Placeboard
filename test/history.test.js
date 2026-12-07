const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const Board = require('../public/board');
const { encodeHistory, decodeHistory, packCell, cellX, cellY, cellColor } = require('../public/history');
const { startServer } = require('../src/server');
const { tempDbPath, connectClient } = require('./helpers');

const toArrayBuffer = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);

test('a square packs into 4 bytes and back, up to a 4096 board', () => {
  for (const [x, y, c] of [[0, 0, 0], [4095, 4095, 15], [1023, 7, 9]]) {
    const v = packCell(x, y, c);
    assert.deepStrictEqual([cellX(v), cellY(v), cellColor(v)], [x, y, c]);
  }
});

test('history encodes and decodes: squares in order, times in seconds from the first', () => {
  const h = decodeHistory(toArrayBuffer(encodeHistory({
    size: 256, xs: [1, 2, 3], ys: [4, 5, 6], colors: [7, 8, 9], times: [10_000, 12_500, 9_000],
  })));
  assert.strictEqual(h.count, 3);
  assert.strictEqual(h.size, 256);
  assert.strictEqual(h.startMs, 10_000);
  assert.deepStrictEqual([...h.cells].map((v) => [cellX(v), cellY(v), cellColor(v)]), [[1, 4, 7], [2, 5, 8], [3, 6, 9]]);
  assert.deepStrictEqual([...h.seconds], [0, 2, 0], 'a time before the first clamps to 0');
  assert.strictEqual(decodeHistory(toArrayBuffer(encodeHistory({ size: 16, xs: [], ys: [], colors: [], times: [] }))).count, 0);
});

test('/api/history replays to exactly the board a new visitor gets', async (t) => {
  const { dbPath, cleanup } = tempDbPath();
  const s = await startServer({ port: 0, dbPath, size: 256, cooldownSeconds: 0 });
  t.after(async () => { await s.close(); cleanup(); });
  const port = s.server.address().port;

  const empty = await fetch(`http://localhost:${port}/api/history`);
  assert.strictEqual(empty.headers.get('content-encoding'), 'gzip');
  assert.strictEqual(decodeHistory(await empty.arrayBuffer()).count, 0, 'blank board, empty history');

  const painter = connectClient(port, { visitorId: crypto.randomUUID() });
  await painter.next(); // board
  const placed = [];
  for (let i = 0; i < 300; i++) {
    const p = [(i * 37) % 256, (i * 11) % 256, 1 + (i % 15)];
    if (i % 50 === 0) p[0] = p[1] = 9; // some squares painted over and over
    painter.send({ type: 'place', x: p[0], y: p[1], color: p[2] });
    placed.push(p);
  }
  for (let n = 0; n < 300;) if ((await painter.next()).type === 'placed') n++;
  painter.ws.close();

  const h = decodeHistory(await (await fetch(`http://localhost:${port}/api/history`)).arrayBuffer());
  assert.strictEqual(h.count, 300);
  assert.deepStrictEqual([...h.cells].map((v) => [cellX(v), cellY(v), cellColor(v)]), placed, 'every placement, in order');

  const replay = Board.createBoard(256);
  for (const v of h.cells) Board.setPixel(replay, cellX(v), cellY(v), cellColor(v));
  const visitor = connectClient(port);
  const { binary } = await visitor.next();
  assert.ok(Buffer.from(replay.cells).equals(binary), 'replayed board matches the live board');
  visitor.ws.close();
});
