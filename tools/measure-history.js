// Measures what a timelapse download costs everyone else: a server with a
// big history (wandering-bot placements, like a long session), one visitor
// placing a pixel every 10 ms and timing each reply, and history requests in
// between. A request that blocks the server shows up as a slow reply.
//
//   node tools/measure-history.js                       2,000,000 placements
//   node tools/measure-history.js --prefill 500000 --crowd 20
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Worker, isMainThread, parentPort } = require('node:worker_threads');
const Database = require('better-sqlite3');
const WebSocket = require('ws');
const { openStore } = require('../src/store');
const { createWalker, botColor } = require('../src/walker');

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map((a) => a.trim().split(/\s+/)));
const PREFILL = Number(args.prefill || 2_000_000);
const CROWD = Number(args.crowd || 10);
const SIZE = 1024;
const PORT = 3124;

function prefill(dbPath, n) {
  openStore(dbPath).close(); // creates the schema
  const db = new Database(dbPath);
  const insert = db.prepare('INSERT INTO placements (x, y, color, user_id, placed_at) VALUES (?, ?, ?, ?, ?)');
  const walkers = Array.from({ length: 200 }, (_, i) => createWalker({ seed: 1000 + i, size: SIZE }));
  const t0 = Date.now() - n * 2;
  db.transaction(() => {
    for (let i = 0; i < n; i++) {
      const b = i % walkers.length;
      const { x, y } = walkers[b].step();
      insert.run(x, y, botColor(b), `bot-${b}`, t0 + i * 2);
    }
  })();
  db.close();
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ms = (n) => `${Math.round(n)} ms`;

// One visitor placing a pixel every 10 ms and timing each reply. It runs in
// a worker thread with its own event loop, so the history downloads this
// process receives can't delay it: it times the server and nothing else.
// Times are absolute (ms since 1970, sub-ms) so both threads agree.
const now = () => performance.timeOrigin + performance.now();

function probeWorker() {
  const ws = new WebSocket(`ws://localhost:${PORT}/ws`, { headers: { Cookie: `pb_id=${crypto.randomUUID()}` } });
  let sentAt = 0;
  let i = 0;
  const send = () => {
    sentAt = now();
    ws.send(JSON.stringify({ type: 'place', x: i % SIZE, y: 0, color: 1 + (i++ % 15) }));
  };
  ws.on('message', (data, isBinary) => {
    if (isBinary || !data.toString().startsWith('{"type":"placed"')) return;
    parentPort.postMessage({ sent: sentAt, rtt: now() - sentAt });
    setTimeout(send, 10);
  });
  ws.once('open', () => { parentPort.postMessage('open'); setTimeout(send, 200); });
  parentPort.on('message', () => { ws.close(); parentPort.close(); });
}

function startProbe() {
  const worker = new Worker(__filename);
  const samples = []; // { sent, rtt }
  const ready = new Promise((resolve) => worker.on('message', (m) => (m === 'open' ? resolve() : samples.push(m))));
  return { ready, samples, stop: () => worker.postMessage('stop') };
}

// The worst reply among pixels sent between `from` and `to`.
function worstReply(samples, from, to) {
  const inWindow = samples.filter((s) => s.sent >= from - 20 && s.sent <= to);
  return inWindow.length ? Math.max(...inWindow.map((s) => s.rtt)) : NaN;
}

// Downloads the history without unzipping it, so this process stays free to
// time the probe. Returns time to first byte, total time and bytes on the wire.
function getHistory() {
  return new Promise((resolve, reject) => {
    const t = performance.now();
    http.get(`http://localhost:${PORT}/api/history`, (res) => {
      const ttfb = performance.now() - t;
      let bytes = 0;
      res.on('data', (d) => { bytes += d.length; });
      res.on('end', () => resolve({ ttfb, total: performance.now() - t, bytes, status: res.statusCode }));
    }).on('error', reject);
  });
}

if (!isMainThread) probeWorker();
else (async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'placeboard-history-'));
  const dbPath = path.join(tmp, 'history.db');
  let server;
  let probe;
  try {
    let t = Date.now();
    prefill(dbPath, PREFILL);
    console.log(`prefilled ${PREFILL.toLocaleString('en')} placements in ${ms(Date.now() - t)}`);

    t = Date.now();
    server = spawn(process.execPath, ['src/server.js'], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, PORT: String(PORT), DB_PATH: dbPath, COOLDOWN_SECONDS: '0' },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    await new Promise((resolve) => server.stdout.on('data', (d) => { if (String(d).includes('running at')) resolve(); }));
    console.log(`server start-up (board rebuilt from the log): ${ms(Date.now() - t)}`);

    probe = startProbe();
    await probe.ready;
    await wait(2000);
    const quiet = probe.samples.map((s) => s.rtt).sort((a, b) => a - b);
    console.log(`a pixel's round trip, nothing else going on: median ${quiet[quiet.length >> 1].toFixed(1)} ms, worst ${ms(quiet.at(-1))}`);

    for (let k = 1; k <= 3; k++) {
      const from = now();
      const r = await getHistory();
      await wait(300); // let the probe report on the last moment of the request
      console.log(`history request ${k}: first byte ${ms(r.ttfb)}, done ${ms(r.total)}, ` +
        `${(r.bytes / 1e6).toFixed(1)} MB on the wire; worst pixel reply meanwhile ${ms(worstReply(probe.samples, from, from + r.total))}`);
      await wait(500);
    }

    const from = now();
    const results = await Promise.all(Array.from({ length: CROWD }, getHistory));
    const until = from + Math.max(...results.map((r) => r.total));
    await wait(300);
    console.log(`${CROWD} history requests at once: all done in ${ms(until - from)}; ` +
      `worst pixel reply meanwhile ${ms(worstReply(probe.samples, from, until))}`);
  } finally {
    if (probe) probe.stop();
    if (server) server.kill();
    await wait(300);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})();
