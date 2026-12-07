const { test } = require('node:test');
const assert = require('node:assert');
const { startServer } = require('../src/server');
const { tempDbPath, connectClient } = require('./helpers');

async function setup(t) {
  const { dbPath, cleanup } = tempDbPath();
  const s = await startServer({ port: 0, dbPath, size: 256 });
  const clients = [];
  t.after(async () => {
    for (const c of clients) c.ws.close();
    await s.close();
    cleanup();
  });
  const port = s.server.address().port;
  const join = async () => {
    const c = connectClient(port);
    clients.push(c);
    await c.next(); // the board
    return c;
  };
  return { join };
}

test('a new page is told how many pages are connected, itself included', async (t) => {
  const { join } = await setup(t);
  const a = await join();
  await a.waitOnline(1);
});

test('everyone sees the count go up when pages join and down when they leave', async (t) => {
  const { join } = await setup(t);
  const a = await join();
  const b = await join();
  const c = await join();
  await Promise.all([a.waitOnline(3), b.waitOnline(3), c.waitOnline(3)]);

  c.ws.close();
  await Promise.all([a.waitOnline(2), b.waitOnline(2)]);
  b.ws.terminate(); // a page that vanishes without a clean close counts too
  await a.waitOnline(1);
});

test('a crowd joining at once is announced in a few messages, not one per join', async (t) => {
  const { join } = await setup(t);
  const watcher = await join();
  let messages = 0;
  watcher.ws.on('message', (d, isBinary) => { if (!isBinary && JSON.parse(d).type === 'online') messages++; });

  await Promise.all(Array.from({ length: 30 }, () => join()));
  await watcher.waitOnline(31);
  assert.ok(messages <= 5, `${messages} online messages for 30 joins`);
});
