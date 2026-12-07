const { test } = require('node:test');
const assert = require('node:assert');
const { startServer } = require('../src/server');
const { tempDbPath, connectClient } = require('./helpers');

async function start(t, dbPath) {
  const s = await startServer({ port: 0, dbPath });
  return { ...s, port: s.server.address().port };
}

test('serves the page with a 256x256 board canvas', async (t) => {
  const { dbPath, cleanup } = tempDbPath();
  const s = await start(t, dbPath);
  t.after(async () => { await s.close(); cleanup(); });
  const res = await fetch(`http://localhost:${s.port}/`);
  assert.strictEqual(res.status, 200);
  assert.match(await res.text(), /<canvas id="board" width="256" height="256">/);
});

test('a new connection first receives the whole board', async (t) => {
  const { dbPath, cleanup } = tempDbPath();
  const s = await start(t, dbPath);
  t.after(async () => { await s.close(); cleanup(); });
  const c = connectClient(s.port);
  const first = await c.next();
  assert.ok(first.binary, 'first message is binary');
  assert.strictEqual(first.binary.length, 256 * 256);
  assert.ok(first.binary.every((b) => b === 0), 'blank board');
  c.ws.close();
});

test('placing a pixel is confirmed and shows up for the next connection', async (t) => {
  const { dbPath, cleanup } = tempDbPath();
  const s = await start(t, dbPath);
  t.after(async () => { await s.close(); cleanup(); });

  const c1 = connectClient(s.port);
  await c1.next(); // board
  c1.send({ type: 'place', x: 12, y: 34, color: 5 });
  const reply = await c1.next();
  assert.strictEqual(reply.type, 'placed');
  assert.deepStrictEqual([reply.x, reply.y, reply.color], [12, 34, 5]);
  c1.ws.close();

  const c2 = connectClient(s.port);
  const { binary } = await c2.next();
  assert.strictEqual(binary[34 * 256 + 12], 5);
  c2.ws.close();
});

test('bad requests are rejected and the connection keeps working', async (t) => {
  const { dbPath, cleanup } = tempDbPath();
  const s = await start(t, dbPath);
  t.after(async () => { await s.close(); cleanup(); });

  const c = connectClient(s.port);
  await c.next(); // board
  c.send('not json');
  assert.deepStrictEqual(await c.next(), { type: 'rejected', reason: 'bad-message' });
  c.send({ type: 'erase', x: 1, y: 1 });
  assert.deepStrictEqual(await c.next(), { type: 'rejected', reason: 'bad-message' });
  c.send({ type: 'place', x: 300, y: 1, color: 2 });
  assert.strictEqual((await c.next()).reason, 'bad-cell');
  c.send({ type: 'place', x: 1, y: 1, color: 99 });
  assert.strictEqual((await c.next()).reason, 'bad-color');
  c.send({ type: 'place', x: 1, y: 1, color: 2 });
  assert.strictEqual((await c.next()).type, 'placed', 'still works after bad input');
  c.ws.close();
});

test('pixels survive a server restart on the same database file', async (t) => {
  const { dbPath, cleanup } = tempDbPath();
  let s2;
  t.after(async () => { if (s2) await s2.close(); cleanup(); });

  const s1 = await start(t, dbPath);
  const c1 = connectClient(s1.port);
  await c1.next();
  c1.send({ type: 'place', x: 200, y: 100, color: 13 });
  await c1.next();
  await s1.close();

  s2 = await start(t, dbPath);
  const c2 = connectClient(s2.port);
  const { binary } = await c2.next();
  assert.strictEqual(binary[100 * 256 + 200], 13);
  c2.ws.close();
});
