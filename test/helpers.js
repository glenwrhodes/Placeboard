const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');
const { decodeSnapshot } = require('../src/snapshot');

// A fresh database file path in the OS temp folder, removed by cleanup().
function tempDbPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'placeboard-test-'));
  return { dbPath: path.join(dir, 'test.db'), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// Opens a WebSocket client and queues incoming messages so tests can await them in order.
// 'online' count messages are kept out of the queue: the latest is in
// client.online, and waitOnline(n) waits until the count reads n. The
// 'cooldown' message sent on connect is kept in client.cooldown instead.
// visitorId sends a pb_id cookie, like a browser that has loaded the page.
function connectClient(port, { visitorId } = {}) {
  const headers = visitorId ? { Cookie: `pb_id=${visitorId}` } : {};
  const ws = new WebSocket(`ws://localhost:${port}/ws`, { headers });
  const queue = [];
  const waiters = [];
  const client = { online: undefined };
  let onlineWaiters = [];
  ws.on('message', (data, isBinary) => {
    // The board arrives packed and compressed; tests get it as one byte per square.
    const msg = isBinary
      ? { binary: Buffer.from(decodeSnapshot(Buffer.from(data), client.size)), wireBytes: data.length }
      : JSON.parse(data.toString());
    if (msg.type === 'board') {
      client.size = msg.size; // always sent just before the board itself
      return;
    }
    if (msg.type === 'cooldown') {
      client.cooldown = msg; // sent once on connect; tests read it from here
      return;
    }
    if (msg.type === 'online') {
      client.online = msg.count;
      onlineWaiters = onlineWaiters.filter((w) => !w(msg.count));
      return;
    }
    // A batch of pixels arrives as one message; tests read them one by one.
    const msgs = msg.type === 'pixels'
      ? Array.from({ length: msg.p.length / 3 }, (_, i) => ({ type: 'pixel', x: msg.p[i * 3], y: msg.p[i * 3 + 1], color: msg.p[i * 3 + 2] }))
      : [msg];
    for (const m of msgs) {
      const w = waiters.shift();
      if (w) w(m); else queue.push(m);
    }
  });
  const waitOnline = (count, timeoutMs = 2000) => new Promise((resolve, reject) => {
    if (client.online === count) return resolve(count);
    const t = setTimeout(() => reject(new Error(`online count stayed ${client.online}, wanted ${count}`)), timeoutMs);
    onlineWaiters.push((n) => { if (n !== count) return false; clearTimeout(t); resolve(n); return true; });
  });
  const next = (timeoutMs = 2000) => new Promise((resolve, reject) => {
    if (queue.length) return resolve(queue.shift());
    const t = setTimeout(() => reject(new Error('timed out waiting for a message')), timeoutMs);
    waiters.push((m) => { clearTimeout(t); resolve(m); });
  });
  const opened = new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  return Object.assign(client, {
    ws, next, opened, waitOnline,
    send: (obj) => ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj)),
  });
}

module.exports = { tempDbPath, connectClient };
