// Browser check for a crowd: one page open, `npm run bots` with 20 bots.
// Takes screenshots as the board fills, then checks the page's board matches
// the server's exactly.
// The bots must never be rejected: they wait out the cooldown like a page.
// Usage: node tools/check-bots.js [count] [seconds] [cooldown seconds, default 0]
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const WebSocket = require('ws');
const { decodeSnapshot } = require('../src/snapshot');
const { withServerPage, ensureDir } = require('./browser');
const { waitForBoard } = require('./paint-helpers');

const COUNT = Number(process.argv[2]) || 20;
const SECONDS = Number(process.argv[3]) || 24;
const COOLDOWN = Number(process.argv[4]) || 0;
const FRAMES_AT = [3, 8, 14, SECONDS - 2]; // seconds after the bots start
const SIZE = { width: 900, height: 760 };

// Pixels on the page's canvas that aren't white.
const paintedOnPage = (page) => page.evaluate(() => {
  const d = document.getElementById('board').getContext('2d').getImageData(0, 0, board.size, board.size).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] !== 255 || d[i + 1] !== 255 || d[i + 2] !== 255) n++;
  return n;
});

// The server's board, fetched the way a new visitor gets it.
const serverBoard = (port) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://localhost:${port}/ws`);
  let size;
  ws.on('message', (data, isBinary) => {
    if (!isBinary) { const m = JSON.parse(data); if (m.type === 'board') size = m.size; return; }
    resolve(Buffer.from(decodeSnapshot(Buffer.from(data), size)));
    ws.close();
  });
  ws.once('error', reject);
});

withServerPage(async (page, { url, openPage }) => {
  await page.setViewportSize(SIZE);
  await waitForBoard(page);
  const port = new URL(url).port;

  const bots = spawn('npm', ['run', 'bots', '--', String(COUNT), '--seconds', String(SECONDS), '--seed', '7',
    '--url', `ws://localhost:${port}/ws`], { shell: true, windowsHide: true });
  let botsOut = '';
  bots.stdout.on('data', (d) => { botsOut += d; process.stdout.write(`[bots] ${d}`); });
  bots.stderr.on('data', (d) => process.stdout.write(`[bots] ${d}`));
  const botsDone = new Promise((r) => bots.on('exit', r));

  try {
    ensureDir('shots/x');
    const frames = [];
    const started = Date.now();
    let last = 0;
    for (const t of FRAMES_AT) {
      await page.waitForTimeout(started + t * 1000 - Date.now());
      const n = await paintedOnPage(page);
      assert.ok(n > last, `board keeps filling (${n} after ${last})`);
      last = n;
      const file = `shots/bots-${String(t).padStart(2, '0')}s.png`;
      frames.push({ t, n, png: await page.screenshot({ path: file }) });
      console.log(`${t}s: ${n} pixels painted on the page  (${file})`);
    }

    await botsDone;
    await page.waitForTimeout(300); // let the last pixels arrive

    const lastReport = botsOut.trim().split(/\r?\n/).filter((l) => l.includes('rejected')).at(-1);
    assert.match(lastReport, /rejected 0$/, 'no bot pixel was rejected');
    console.log(`bots' final report: ${lastReport.trim()}`);

    // The page, which only ever got live updates, matches the server exactly.
    const server = await serverBoard(port);
    const pageCells = await page.evaluate(() => Array.from(board.cells));
    let diff = 0;
    for (let i = 0; i < server.length; i++) if (server[i] !== pageCells[i]) diff++;
    assert.strictEqual(diff, 0, 'page board matches the server board');
    const serverPainted = server.filter((c) => c !== 0).length;
    console.log(`after the bots stopped: page and server boards identical (${serverPainted} painted cells)`);

    // A filmstrip of the frames, side by side.
    const strip = await openPage({ width: 4 * (SIZE.width / 2) + 24, height: SIZE.height / 2 + 36 });
    await strip.setContent(`<body style="margin:0;display:flex;gap:8px;background:#000;color:#ccc;font:14px system-ui">
      ${frames.map((f) => `<figure style="margin:0"><img width="${SIZE.width / 2}" src="data:image/png;base64,${f.png.toString('base64')}">
        <figcaption style="padding:6px">${f.t}s: ${f.n} pixels</figcaption></figure>`).join('')}</body>`);
    await strip.waitForFunction(() => [...document.images].every((i) => i.complete));
    await strip.screenshot({ path: 'shots/bots-filmstrip.png' });
    console.log('saved shots/bots-filmstrip.png');
  } finally {
    if (bots.exitCode === null) spawnSync('taskkill', ['/pid', String(bots.pid), '/T', '/F'], { windowsHide: true });
  }
}, { env: { COOLDOWN_SECONDS: String(COOLDOWN) } });
