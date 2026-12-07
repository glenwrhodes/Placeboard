const { test } = require('node:test');
const assert = require('node:assert');
const { startServer } = require('../src/server');
const { tempDbPath, connectClient } = require('./helpers');

async function setup(t) {
  const { dbPath, cleanup } = tempDbPath();
  // These tests place many pixels from one page, so no cooldown here.
  const s = await startServer({ port: 0, dbPath, size: 256, cooldownSeconds: 0 });
  const clients = [];
  t.after(async () => {
    for (const c of clients) c.ws.close();
    await s.close();
    cleanup();
  });
  const port = s.server.address().port;
  // Connects a client and consumes its first message (the board).
  const join = async () => {
    const c = connectClient(port);
    clients.push(c);
    c.board = (await c.next()).binary;
    return c;
  };
  return { join };
}

const pick = (m) => ({ type: m.type, x: m.x, y: m.y, color: m.color });

test('a pixel placed on one page is sent to every other page', async (t) => {
  const { join } = await setup(t);
  const a = await join();
  const b = await join();
  const c = await join();

  a.send({ type: 'place', x: 40, y: 50, color: 7 });

  assert.deepStrictEqual(pick(await a.next()), { type: 'placed', x: 40, y: 50, color: 7 });
  const want = { type: 'pixel', x: 40, y: 50, color: 7 };
  assert.deepStrictEqual(pick(await a.next()), want, 'sender gets it too');
  assert.deepStrictEqual(pick(await b.next()), want);
  assert.deepStrictEqual(pick(await c.next()), want);
});

test('pixels from different pages arrive everywhere in the same order', async (t) => {
  const { join } = await setup(t);
  const a = await join();
  const b = await join();

  a.send({ type: 'place', x: 1, y: 1, color: 4 });
  b.send({ type: 'place', x: 1, y: 1, color: 11 }); // same cell, painted over
  a.send({ type: 'place', x: 2, y: 2, color: 6 });

  const pixelsSeenBy = async (client) => {
    const seen = [];
    while (seen.length < 3) {
      const m = await client.next();
      if (m.type === 'pixel') seen.push(`${m.x},${m.y},${m.color}`);
    }
    return seen;
  };
  const [seenA, seenB] = await Promise.all([pixelsSeenBy(a), pixelsSeenBy(b)]);
  assert.deepStrictEqual(seenA, seenB, 'both pages saw the same order');
  // Both pages end with the same colour on the contested square.
  const last = seenA.filter((s) => s.startsWith('1,1,')).at(-1);
  assert.ok(last === '1,1,4' || last === '1,1,11');
});

test('rejected placements are not sent to other pages', async (t) => {
  const { join } = await setup(t);
  const a = await join();
  const b = await join();

  a.send({ type: 'place', x: 999, y: 0, color: 1 });
  a.send({ type: 'place', x: 0, y: 0, color: 42 });
  a.send('garbage');
  a.send({ type: 'place', x: 9, y: 9, color: 2 });

  // b's very next message is the one valid pixel: nothing rejected leaked through.
  assert.deepStrictEqual(pick(await b.next()), { type: 'pixel', x: 9, y: 9, color: 2 });
});

test('a page that joins later gets earlier pixels in its board, then live ones', async (t) => {
  const { join } = await setup(t);
  const a = await join();
  a.send({ type: 'place', x: 100, y: 120, color: 13 });
  await a.next(); // placed
  await a.next(); // pixel

  const late = await join();
  assert.strictEqual(late.board[120 * 256 + 100], 13, 'earlier pixel is in the board');

  a.send({ type: 'place', x: 101, y: 120, color: 12 });
  assert.deepStrictEqual(pick(await late.next()), { type: 'pixel', x: 101, y: 120, color: 12 });
});

test('a page that closed does not stop others getting pixels', async (t) => {
  const { join } = await setup(t);
  const a = await join();
  const gone = await join();
  const b = await join();
  gone.ws.close();
  await new Promise((r) => gone.ws.once('close', r));

  a.send({ type: 'place', x: 3, y: 4, color: 5 });
  assert.deepStrictEqual(pick(await b.next()), { type: 'pixel', x: 3, y: 4, color: 5 });
});

test('pixels placed close together reach other pages in a few batched messages', async (t) => {
  const { join } = await setup(t);
  const a = await join();
  const b = await join();
  let batches = 0;
  b.ws.on('message', (d, isBinary) => { if (!isBinary && d.toString().startsWith('{"type":"pixels"')) batches++; });
  for (let i = 0; i < 30; i++) a.send({ type: 'place', x: i, y: 7, color: 9 });
  for (let i = 0; i < 30; i++) {
    assert.deepStrictEqual(pick(await b.next()), { type: 'pixel', x: i, y: 7, color: 9 }, `pixel ${i} in order`);
  }
  assert.ok(batches <= 3, `${batches} messages carried 30 pixels`);
});
