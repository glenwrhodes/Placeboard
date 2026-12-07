const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

// A fresh database file path in the OS temp folder, removed by cleanup().
function tempDbPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'placeboard-test-'));
  return { dbPath: path.join(dir, 'test.db'), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// Opens a WebSocket client and queues incoming messages so tests can await them in order.
function connectClient(port) {
  const ws = new WebSocket(`ws://localhost:${port}/ws`);
  const queue = [];
  const waiters = [];
  ws.on('message', (data, isBinary) => {
    const msg = isBinary ? { binary: Buffer.from(data) } : JSON.parse(data.toString());
    const w = waiters.shift();
    if (w) w(msg); else queue.push(msg);
  });
  const next = (timeoutMs = 2000) => new Promise((resolve, reject) => {
    if (queue.length) return resolve(queue.shift());
    const t = setTimeout(() => reject(new Error('timed out waiting for a message')), timeoutMs);
    waiters.push((m) => { clearTimeout(t); resolve(m); });
  });
  const opened = new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  return { ws, next, opened, send: (obj) => ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj)) };
}

module.exports = { tempDbPath, connectClient };
