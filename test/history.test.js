const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const Board = require('../public/board');
const { encodeHistory, decodeHistory, packCell, cellX, cellY, cellColor } = require('../public/history');
const { startServer } = require('../src/server');
const { createHistoryLog } = require('../src/history-log');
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
  const s = await startServer({ port: 0, dbPath, size: 256, cooldownSeconds: 0, historyReuseMs: 0 });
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

test('the in-memory log encodes exactly like encodeHistory, and grows as needed', () => {
  const log = createHistoryLog({ size: 256, capacity: 2 });
  const data = { size: 256, xs: [], ys: [], colors: [], times: [] };
  for (let i = 0; i < 1000; i++) {
    const p = [i % 256, (i * 3) % 256, i % 16, 50_000 + i * 700 - (i === 500 ? 60_000 : 0)];
    log.append(...p);
    data.xs.push(p[0]); data.ys.push(p[1]); data.colors.push(p[2]); data.times.push(p[3]);
  }
  assert.strictEqual(log.count, 1000);
  assert.ok(Buffer.from(log.encode()).equals(Buffer.from(encodeHistory(data))));
  assert.strictEqual(createHistoryLog({ size: 16 }).encode().length, 16, 'empty log: just the header');
});

test('the history survives a restart, rebuilt from the log with the board', async (t) => {
  const { dbPath, cleanup } = tempDbPath();
  let s2;
  t.after(async () => { if (s2) await s2.close(); cleanup(); });
  const s1 = await startServer({ port: 0, dbPath, size: 256, cooldownSeconds: 0 });
  const c = connectClient(s1.server.address().port);
  await c.next(); // board
  for (let i = 0; i < 5; i++) c.send({ type: 'place', x: i, y: 1, color: 4 });
  for (let n = 0; n < 5;) if ((await c.next()).type === 'placed') n++;
  const before = await (await fetch(`http://localhost:${s1.server.address().port}/api/history`)).arrayBuffer();
  c.ws.close();
  await s1.close();
  s2 = await startServer({ port: 0, dbPath, size: 256, cooldownSeconds: 0 });
  const after = await (await fetch(`http://localhost:${s2.server.address().port}/api/history`)).arrayBuffer();
  assert.strictEqual(decodeHistory(after).count, 5);
  assert.ok(Buffer.from(after).equals(Buffer.from(before)), 'same bytes after the restart');
});

test('a gzipped history is reused for a few seconds, then made afresh', async (t) => {
  const { dbPath, cleanup } = tempDbPath();
  const s = await startServer({ port: 0, dbPath, size: 256, cooldownSeconds: 0, historyReuseMs: 300 });
  t.after(async () => { await s.close(); cleanup(); });
  const port = s.server.address().port;
  const count = async () => decodeHistory(await (await fetch(`http://localhost:${port}/api/history`)).arrayBuffer()).count;
  const c = connectClient(port);
  await c.next(); // board
  const place = async (x) => {
    c.send({ type: 'place', x, y: 0, color: 4 });
    while ((await c.next()).type !== 'placed');
  };
  await place(0);
  assert.strictEqual(await count(), 1);
  await place(1);
  assert.strictEqual(await count(), 1, 'within the reuse time: the same history');
  const crowd = await Promise.all(Array.from({ length: 5 }, count));
  assert.deepStrictEqual(crowd, [1, 1, 1, 1, 1]);
  await new Promise((r) => setTimeout(r, 350));
  assert.strictEqual(await count(), 2, 'after it: made afresh with the new pixel');
  c.ws.close();
});
