// Browser check for the timelapse: bots draw for a while, then Timelapse
// redraws the whole canvas from blank in about 20 s, stops on the last frame,
// and Back to live returns to the live board. The bots keep drawing throughout, so the live board must come back
// complete. Saves a filmstrip of the replay.
// Usage: node tools/check-timelapse.js [bots] [seconds of drawing first]
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const WebSocket = require('ws');
const { decodeSnapshot } = require('../src/snapshot');
const { withServerPage, ensureDir } = require('./browser');
const { waitForBoard } = require('./paint-helpers');

const BOTS = Number(process.argv[2]) || 60;
const DRAW_S = Number(process.argv[3]) || 15;
const VIEW = { width: 900, height: 760 };

// Squares on the canvas that aren't white.
const paintedOnCanvas = (page) => page.evaluate(() => {
  const d = document.getElementById('board').getContext('2d').getImageData(0, 0, board.size, board.size).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] !== 255 || d[i + 1] !== 255 || d[i + 2] !== 255) n++;
  return n;
});

// Squares where the canvas doesn't show `which`: the replay's own end state
// ('history') or the page's live board ('live').
const canvasDiff = (page, which) => page.evaluate((which) => {
  let cells = board.cells;
  if (which === 'history') {
    const h = replay.history;
    cells = new Uint8Array(board.size * board.size);
    for (const v of h.cells) cells[History.cellY(v) * board.size + History.cellX(v)] = History.cellColor(v);
  }
  const rgb = Board.PALETTE.map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
  const d = document.getElementById('board').getContext('2d').getImageData(0, 0, board.size, board.size).data;
  let diff = 0;
  for (let i = 0; i < cells.length; i++) {
    const [r, g, b] = rgb[cells[i]];
    if (d[i * 4] !== r || d[i * 4 + 1] !== g || d[i * 4 + 2] !== b) diff++;
  }
  return diff;
}, which);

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
  await page.setViewportSize(VIEW);
  await waitForBoard(page);
  const port = new URL(url).port;
  // Bots draw first, then keep drawing through the whole replay.
  const bots = spawn('npm', ['run', 'bots', '--', String(BOTS), '--rate', '10', '--seed', '3',
    '--seconds', String(DRAW_S + 26), '--url', `ws://localhost:${port}/ws`], { shell: true, windowsHide: true });
  const botsDone = new Promise((r) => bots.on('exit', r));

  try {
    ensureDir('shots/x');
    const frames = [];
    const frame = async (label) => {
      const png = await page.screenshot({ path: `shots/timelapse-${frames.length}.png` });
      const n = await paintedOnCanvas(page);
      frames.push({ label, n, png });
      console.log(`  ${label}: ${n} squares on the canvas`);
      return n;
    };

    await page.waitForTimeout(DRAW_S * 1000);
    const before = await frame(`live, after ${DRAW_S}s of ${BOTS} bots`);
    assert.ok(before > 1000, 'the bots drew plenty');

    // Count 'place' messages from here on: clicks during the replay must send none.
    await page.evaluate(() => {
      window.__placeSends = 0;
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        if (typeof data === 'string' && data.includes('"place"')) window.__placeSends++;
        return send.call(this, data);
      };
    });
    await page.click('#timelapse');
    await page.waitForSelector('#board[data-replay="playing"]');
    const pressed = Date.now();
    const count = await page.evaluate(() => replay.history.count);
    console.log(`pressed Timelapse: ${count} placements to replay`);

    let last = -1;
    for (const at of [1, 5, 10, 15]) {
      await page.waitForTimeout(pressed + at * 1000 - Date.now());
      const n = await frame(`timelapse ${at}s`);
      assert.ok(n > last, `the canvas fills up (${n} after ${last})`);
      if (at === 1) assert.ok(n < before * 0.15, 'it started from a nearly blank board');
      if (at === 5) {
        const box = await page.locator('#board').boundingBox();
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      }
      last = n;
    }
    await page.waitForSelector('#board[data-replay="ended"]', { timeout: 10000 });
    const tookS = (Date.now() - pressed) / 1000;
    await frame(`timelapse end (${tookS.toFixed(1)}s)`);
    assert.ok(tookS > 19 && tookS < 21.5, `played in about 20 s (${tookS.toFixed(1)} s)`);
    assert.strictEqual(await page.evaluate(() => replay.timeline.index), count, 'every placement was drawn');
    assert.strictEqual(await page.evaluate(() => window.__placeSends), 0, 'a click during the replay painted nothing');
    assert.strictEqual(await canvasDiff(page, 'history'), 0, 'the last frame is exactly the board when Timelapse was pressed');
    console.log(`the replay drew all ${count} placements in ${tookS.toFixed(1)} s; its last frame is exact; a click during it sent nothing`);

    await page.waitForTimeout(1000);
    assert.strictEqual(await page.evaluate(() => document.getElementById('board').dataset.replay), 'ended', 'it waits on the last frame');
    await page.click('#timelapse'); // Back to live
    await page.waitForFunction(() => !document.getElementById('board').dataset.replay, null, { timeout: 3000 });
    const after = await frame('back to live');
    assert.ok(after >= last, 'the live board has the pixels drawn during the replay too');
    assert.strictEqual(await canvasDiff(page, 'live'), 0, 'canvas shows the live board');
    assert.strictEqual(await page.locator('#timelapse').innerText(), '▶ Timelapse');
    console.log('back to the live board, with the pixels the bots drew during the replay');

    await botsDone;
    await page.waitForTimeout(300);
    const server = await serverBoard(port);
    const pageCells = await page.evaluate(() => Array.from(board.cells));
    let diff = 0;
    for (let i = 0; i < server.length; i++) if (server[i] !== pageCells[i]) diff++;
    assert.strictEqual(diff, 0, 'page board matches the server board');
    console.log(`after the bots stopped: page and server boards identical (${server.filter((c) => c).length} painted squares)`);

    const w = VIEW.width / 2;
    const strip = await openPage({ width: 3 * w + 32, height: 2 * (VIEW.height / 2 + 36) + 8 });
    await strip.setContent(`<body style="margin:0;display:grid;grid-template-columns:repeat(3,${w}px);gap:8px;background:#000;color:#ccc;font:14px system-ui">
      ${frames.map((f) => `<figure style="margin:0"><img width="${w}" src="data:image/png;base64,${f.png.toString('base64')}">
        <figcaption style="padding:6px">${f.label}: ${f.n} squares</figcaption></figure>`).join('')}</body>`);
    await strip.waitForFunction(() => [...document.images].every((i) => i.complete));
    await strip.screenshot({ path: 'shots/timelapse-filmstrip.png' });
    console.log('saved shots/timelapse-filmstrip.png');
  } finally {
    if (bots.exitCode === null) spawnSync('taskkill', ['/pid', String(bots.pid), '/T', '/F'], { windowsHide: true });
  }
});
