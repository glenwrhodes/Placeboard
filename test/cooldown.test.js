const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const Board = require('../public/board');
const { openStore } = require('../src/store');
const { createGame } = require('../src/game');
const { startServer, readVisitorId } = require('../src/server');
const { tempDbPath, connectClient } = require('./helpers');

// ---- the rule itself (game.js) ----

test('a second pixel inside the cooldown is rejected, not saved, and says how long to wait', () => {
  const store = openStore(':memory:');
  const game = createGame({ store, size: 256, cooldownMs: 5000 });
  assert.strictEqual(game.place('u', 1, 1, 4, 1000).waitMs, 5000);
  assert.deepStrictEqual(game.place('u', 2, 2, 4, 3000), { ok: false, reason: 'cooldown', waitMs: 3000 });
  assert.strictEqual(Board.getPixel(game.board, 2, 2), 0);
  assert.strictEqual(store.countPlacements(), 1);
  assert.strictEqual(game.place('other', 2, 2, 4, 3000).ok, true, 'another user is not held up');
  assert.strictEqual(game.place('u', 2, 2, 5, 6000).ok, true, 'allowed again once the time is up');
});

test('a bad request during the cooldown is reported as bad, and does not restart the wait', () => {
  const game = createGame({ store: openStore(':memory:'), size: 256, cooldownMs: 5000 });
  game.place('u', 1, 1, 4, 1000);
  assert.strictEqual(game.place('u', 999, 1, 4, 2000).reason, 'bad-cell');
  assert.strictEqual(game.place('u', 3, 3, 4, 6000).ok, true);
});

test('cooldown 0 means no waiting', () => {
  const game = createGame({ store: openStore(':memory:'), size: 256, cooldownMs: 0 });
  for (let i = 0; i < 5; i++) assert.strictEqual(game.place('u', i, 0, 4, 1000).ok, true);
});

// ---- the visitor cookie ----

test('readVisitorId takes only a well-formed pb_id', () => {
  const id = crypto.randomUUID();
  assert.strictEqual(readVisitorId(`a=1; pb_id=${id}; b=2`), id);
  assert.strictEqual(readVisitorId(undefined), null);
  assert.strictEqual(readVisitorId('pb_id=admin'), null);
  assert.strictEqual(readVisitorId(`xpb_id=${id}`), null);
});

async function start(t, opts = {}) {
  const { dbPath, cleanup } = tempDbPath();
  const s = await startServer({ port: 0, dbPath, size: 256, ...opts });
  const clients = [];
  t.after(async () => {
    for (const c of clients) c.ws.close();
    await s.close();
    cleanup();
  });
  const port = s.server.address().port;
  const join = async (visitorId) => {
    const c = connectClient(port, { visitorId });
    clients.push(c);
    await c.next(); // board
    return c;
  };
  return { port, join };
}

// Next reply to our own placement, skipping the pixel batches everyone gets.
async function reply(c) {
  for (;;) {
    const m = await c.next();
    if (m.type !== 'pixel') return m;
  }
}

test('the page hands out a visitor cookie once, and keeps it', async (t) => {
  const { port } = await start(t);
  const first = await fetch(`http://localhost:${port}/`);
  const set = first.headers.get('set-cookie');
  assert.match(set, /^pb_id=[0-9a-f-]{36};/);
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=Lax/);
  const cookie = set.split(';')[0];
  const again = await fetch(`http://localhost:${port}/`, { headers: { Cookie: cookie } });
  assert.strictEqual(again.headers.get('set-cookie'), null, 'not replaced when sent back');
});

// ---- over the WebSocket ----

test('clicking twice quickly places only the first pixel', async (t) => {
  const { join } = await start(t); // the default 5 s cooldown
  const me = await join(crypto.randomUUID());
  const watcher = await join(crypto.randomUUID());

  me.send({ type: 'place', x: 10, y: 10, color: 4 });
  me.send({ type: 'place', x: 11, y: 10, color: 4 });
  const first = await reply(me);
  assert.strictEqual(first.type, 'placed');
  assert.strictEqual(first.waitMs, 5000);
  const second = await reply(me);
  assert.strictEqual(second.type, 'rejected');
  assert.strictEqual(second.reason, 'cooldown');
  assert.ok(second.waitMs > 4000 && second.waitMs <= 5000, `wait ${second.waitMs} ms`);

  // Other pages see the first pixel and nothing else.
  assert.deepStrictEqual(await watcher.next(), { type: 'pixel', x: 10, y: 10, color: 4 });
  await assert.rejects(watcher.next(200), /timed out/);
});

test('two tabs with the same cookie share one cooldown; another visitor does not', async (t) => {
  const { join } = await start(t);
  const id = crypto.randomUUID();
  const tab1 = await join(id);
  const tab2 = await join(id);
  const someoneElse = await join(crypto.randomUUID());

  tab1.send({ type: 'place', x: 1, y: 1, color: 4 });
  assert.strictEqual((await reply(tab1)).type, 'placed');
  tab2.send({ type: 'place', x: 2, y: 1, color: 4 });
  assert.strictEqual((await reply(tab2)).reason, 'cooldown', 'the other tab waits too');
  someoneElse.send({ type: 'place', x: 3, y: 1, color: 4 });
  assert.strictEqual((await reply(someoneElse)).type, 'placed');
});

test('reconnecting with the same cookie does not skip the cooldown', async (t) => {
  const { join } = await start(t);
  const id = crypto.randomUUID();
  const before = await join(id);
  before.send({ type: 'place', x: 1, y: 1, color: 4 });
  await reply(before);
  before.ws.close();
  const after = await join(id);
  after.send({ type: 'place', x: 2, y: 1, color: 4 });
  assert.strictEqual((await reply(after)).reason, 'cooldown');
});

test('once the cooldown is over the next pixel is placed', async (t) => {
  const { join } = await start(t, { cooldownSeconds: 0.2 });
  const me = await join(crypto.randomUUID());
  me.send({ type: 'place', x: 1, y: 1, color: 4 });
  assert.strictEqual((await reply(me)).waitMs, 200);
  await new Promise((r) => setTimeout(r, 250));
  me.send({ type: 'place', x: 2, y: 1, color: 4 });
  assert.strictEqual((await reply(me)).type, 'placed');
});

test('silly cooldowns are refused', () => {
  for (const cooldownSeconds of [-1, NaN, 100000]) {
    assert.throws(() => startServer({ port: 0, dbPath: ':memory:', cooldownSeconds }), /cooldown/);
  }
});

test('on connect a page is told its wait as it stands, so a reload keeps the countdown', async (t) => {
  const { join } = await start(t);
  const id = crypto.randomUUID();
  const fresh = await join(id);
  assert.deepStrictEqual(fresh.cooldown, { type: 'cooldown', waitMs: 0, cooldownMs: 5000 }, 'ready at first');
  fresh.send({ type: 'place', x: 1, y: 1, color: 4 });
  await reply(fresh);
  const reloaded = await join(id);
  assert.ok(reloaded.cooldown.waitMs > 4000 && reloaded.cooldown.waitMs <= 5000, `wait ${reloaded.cooldown.waitMs} ms`);
  const stranger = await join(crypto.randomUUID());
  assert.strictEqual(stranger.cooldown.waitMs, 0);
});

test('with the cooldown off, pages are told cooldownMs 0', async (t) => {
  const { join } = await start(t, { cooldownSeconds: 0 });
  const c = await join(crypto.randomUUID());
  assert.deepStrictEqual(c.cooldown, { type: 'cooldown', waitMs: 0, cooldownMs: 0 });
});

// ---- step 12: the cooldown survives a restart ----

test('the store finds each user\'s latest placement since a time, reading only recent rows', () => {
  const store = openStore(':memory:');
  store.addPlacement({ x: 0, y: 0, color: 1, userId: 'old', placedAt: 100 });
  store.addPlacement({ x: 0, y: 0, color: 1, userId: 'a', placedAt: 1000 });
  store.addPlacement({ x: 0, y: 0, color: 1, userId: 'b', placedAt: 1500 });
  store.addPlacement({ x: 0, y: 0, color: 1, userId: 'a', placedAt: 2000 });
  assert.deepStrictEqual(store.lastPlacementsSince(900).sort(), [['a', 2000], ['b', 1500]]);
  assert.deepStrictEqual(store.lastPlacementsSince(5000), []);
});

test('a game rebuilt from the log still knows who is waiting', () => {
  const store = openStore(':memory:');
  const g1 = createGame({ store, size: 256, cooldownMs: 5000 });
  g1.place('done', 2, 2, 4, 4_000);
  g1.place('waiting', 1, 1, 4, 10_000);
  const g2 = createGame({ store, size: 256, cooldownMs: 5000, now: 12_000 });
  assert.strictEqual(g2.waitMs('waiting', 12_000), 3000);
  assert.strictEqual(g2.place('waiting', 3, 3, 4, 12_000).reason, 'cooldown');
  assert.strictEqual(g2.waitMs('done', 12_000), 0);
  assert.strictEqual(g2.place('done', 3, 3, 4, 12_000).ok, true);
});

test('if the clock went back across a restart, nobody waits longer than one cooldown', () => {
  const store = openStore(':memory:');
  createGame({ store, size: 256, cooldownMs: 5000 }).place('u', 1, 1, 4, 3_600_000);
  const g = createGame({ store, size: 256, cooldownMs: 5000, now: 1000 }); // an hour earlier
  assert.strictEqual(g.waitMs('u', 1000), 5000);
});

test('restarting the server does not reset a visitor\'s cooldown', async (t) => {
  const { dbPath, cleanup } = tempDbPath();
  let s2;
  t.after(async () => { if (s2) await s2.close(); cleanup(); });
  const id = crypto.randomUUID();

  const s1 = await startServer({ port: 0, dbPath, size: 256 });
  const c1 = connectClient(s1.server.address().port, { visitorId: id });
  await c1.next(); // board
  c1.send({ type: 'place', x: 1, y: 1, color: 4 });
  assert.strictEqual((await c1.next()).type, 'placed');
  await s1.close();

  s2 = await startServer({ port: 0, dbPath, size: 256 });
  const c2 = connectClient(s2.server.address().port, { visitorId: id });
  await c2.next(); // board
  assert.ok(c2.cooldown.waitMs > 4000, `still waiting after the restart: ${c2.cooldown.waitMs} ms`);
  c2.send({ type: 'place', x: 2, y: 1, color: 4 });
  assert.strictEqual((await c2.next()).reason, 'cooldown');
  c2.ws.close();
});
