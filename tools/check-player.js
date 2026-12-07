// Browser check for the timelapse player, on a big history (2 million
// placements by default): play, pause, drag the scrub bar back and forth with
// the mouse (every seek timed, and the canvas checked square by square
// against a slow replay), the speeds, Space, the end, and Esc.
// Usage: node tools/check-player.js [placements]
const assert = require('node:assert');
const { withServerPage, ensureDir, SLOW } = require('./browser');
const { waitForBoard } = require('./paint-helpers');
const { prefill } = require('./prefill');

const PLACEMENTS = Number(process.argv[2]) || 2_000_000;
const VIEW = { width: 1280, height: 800 };
const TOL = SLOW > 1 ? 0.4 : 0.2; // how far playback rates may stray (wider on CI)

const index = (page) => page.evaluate(() => Number(document.getElementById('board').dataset.replayIndex));
const state = (page) => page.evaluate(() => document.getElementById('board').dataset.replay || 'live');

// Squares where the canvas differs from the board after the first `k`
// placements, worked out the slow obvious way from the downloaded history.
const canvasVsReplay = (page) => page.evaluate(() => {
  const { history, timeline } = replay;
  const k = timeline.index;
  const cells = new Uint8Array(board.size * board.size);
  for (let i = 0; i < k; i++) {
    const v = history.cells[i];
    cells[History.cellY(v) * board.size + History.cellX(v)] = History.cellColor(v);
  }
  const d = document.getElementById('board').getContext('2d').getImageData(0, 0, board.size, board.size).data;
  const rgb = Board.PALETTE.map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
  let diff = 0;
  for (let i = 0; i < cells.length; i++) {
    const [r, g, b] = rgb[cells[i]];
    if (d[i * 4] !== r || d[i * 4 + 1] !== g || d[i * 4 + 2] !== b) diff++;
  }
  return { k, diff };
});

// Seek times recorded by the page (performance.measure 'pb:seek'), then cleared.
const takeSeeks = (page) => page.evaluate(() => {
  const ms = performance.getEntriesByName('pb:seek').map((e) => e.duration);
  performance.clearMeasures('pb:seek');
  return ms;
});

// Placements per second while playing, over `ms`.
async function rate(page, ms = 1000) {
  const a = await index(page);
  const t = Date.now();
  await page.waitForTimeout(ms);
  return ((await index(page)) - a) / ((Date.now() - t) / 1000);
}

withServerPage(async (page, { openPage }) => {
  ensureDir('shots/x');
  await page.setViewportSize(VIEW);
  await waitForBoard(page);
  const shots = [];
  const shot = async (label) => {
    const file = `shots/player-${shots.length}.png`;
    shots.push({ label, png: await page.screenshot({ path: file }) });
  };

  // 1. Open: download, decode and take the snapshots.
  let t = Date.now();
  await page.click('#timelapse');
  await page.waitForSelector('#board[data-replay]', { timeout: 30000 });
  const openMs = Date.now() - t;
  const info = await page.evaluate(() => ({
    count: replay.timeline.count,
    snapshots: replay.timeline.snapshotCount,
    every: replay.timeline.snapshotEvery,
    buildMs: performance.getEntriesByName('pb:timeline')[0].duration,
  }));
  assert.strictEqual(info.count, PLACEMENTS);
  console.log(`1. Timelapse opened in ${openMs} ms for ${info.count.toLocaleString('en')} placements ` +
    `(${info.snapshots} snapshots every ${info.every.toLocaleString('en')}, built in ${Math.round(info.buildMs)} ms)`);

  // 2. It plays, at about count / 20 s.
  assert.strictEqual(await state(page), 'playing');
  const time1 = await page.locator('#replay-time').innerText();
  const r1 = await rate(page, 1500);
  const time2 = await page.locator('#replay-time').innerText();
  assert.ok(Math.abs(r1 / (PLACEMENTS / 20) - 1) < TOL, `1x plays ${Math.round(r1)}/s`);
  assert.notStrictEqual(time1, time2, 'the time on screen moves on');
  await shot('playing at 1×');
  console.log(`2. playing at 1×: ${Math.round(r1).toLocaleString('en')} placements/s; time on screen "${time1}" → "${time2}"`);

  // 3. Pause holds still.
  await page.click('#play');
  assert.strictEqual(await state(page), 'paused');
  const held = await index(page);
  await page.waitForTimeout(800);
  assert.strictEqual(await index(page), held, 'paused: nothing moves');
  assert.deepStrictEqual(await canvasVsReplay(page), { k: held, diff: 0 });
  console.log(`3. paused at ${held.toLocaleString('en')}: stays put, canvas exact`);

  // 4. Drag the scrub bar back and forth with the mouse.
  const bar = await page.locator('#scrub').boundingBox();
  const xAt = (f) => bar.x + 8 + f * (bar.width - 16); // the thumb's centre stays 8 px inside the ends
  const y = bar.y + bar.height / 2;
  await takeSeeks(page);
  await page.mouse.move(xAt(held / PLACEMENTS), y);
  await page.mouse.down();
  const stops = [0.9, 0.1, 0.7, 0.25, 0.97, 0.03, 0.5];
  for (const f of stops) {
    await page.mouse.move(xAt(f), y, { steps: 12 });
    const { k, diff } = await canvasVsReplay(page);
    assert.strictEqual(diff, 0, `canvas exact at ${k}`);
    assert.ok(Math.abs(k / PLACEMENTS - f) < 0.02, `bar at ${f} shows ${k}`);
    if (f === 0.1 || f === 0.97) await shot(`scrubbed to ${Math.round(f * 100)}%`);
  }
  await page.mouse.up();
  const seeks = (await takeSeeks(page)).sort((a, b) => a - b);
  const p = (q) => seeks[Math.min(seeks.length - 1, Math.floor(q * seeks.length))].toFixed(1);
  assert.ok(seeks.length >= stops.length * 8, `${seeks.length} seeks`);
  assert.ok(seeks.at(-1) < 50 * SLOW, `every seek under ${50 * SLOW} ms (worst ${seeks.at(-1).toFixed(1)})`);
  assert.strictEqual(await state(page), 'paused', 'still paused after the drag');
  console.log(`4. dragged the bar back and forth through ${stops.map((f) => `${f * 100}%`).join(', ')}: ` +
    `${seeks.length} seeks, median ${p(0.5)} ms, 95th ${p(0.95)} ms, worst ${p(1)} ms; canvas exact at every stop`);

  // 5. Speeds: 4x and ½x against 1x.
  await page.mouse.move(xAt(0.2), y);
  await page.mouse.down();
  await page.mouse.up();
  await page.click('#speeds button[data-speed="4"]');
  await page.click('#play');
  const r4 = await rate(page, 800);
  await page.click('#speeds button[data-speed="0.5"]');
  const rHalf = await rate(page, 1000);
  assert.ok(Math.abs(r4 / r1 / 4 - 1) < TOL, `4x is ${(r4 / r1).toFixed(2)}x`);
  assert.ok(Math.abs(rHalf / r1 / 0.5 - 1) < TOL, `½x is ${(rHalf / r1).toFixed(2)}x`);
  console.log(`5. speeds: 4× ran ${(r4 / r1).toFixed(2)}× as fast as 1×, ½× ran ${(rHalf / r1).toFixed(2)}×`);

  // 6. Space pauses and plays.
  await page.keyboard.press('Space');
  assert.strictEqual(await state(page), 'paused');
  await page.keyboard.press('Space');
  assert.strictEqual(await state(page), 'playing');
  console.log('6. Space pauses and plays');

  // 7. The end: it stops on the last frame, which is the live board.
  await page.click('#speeds button[data-speed="4"]');
  await page.waitForSelector('#board[data-replay="ended"]', { timeout: 20000 });
  assert.strictEqual(await index(page), PLACEMENTS);
  assert.deepStrictEqual(await canvasVsReplay(page), { k: PLACEMENTS, diff: 0 });
  await page.waitForTimeout(500);
  assert.strictEqual(await state(page), 'ended', 'stays on the last frame');
  await shot('the end');
  console.log('7. at the end it stops on the last frame (exact) and stays there');

  // 8. Esc: back to live.
  await page.keyboard.press('Escape');
  assert.strictEqual(await state(page), 'live');
  assert.ok(await page.locator('#player').isHidden());
  assert.strictEqual(await page.locator('#timelapse').innerText(), '▶ Timelapse');
  console.log('8. Esc: back to the live board, player gone');

  const w = VIEW.width / 2;
  const strip = await openPage({ width: 2 * w + 8, height: 2 * (VIEW.height / 2 + 32) + 8 });
  await strip.setContent(`<body style="margin:0;display:grid;grid-template-columns:repeat(2,${w}px);gap:8px;background:#000;color:#ccc;font:14px system-ui">
    ${shots.map((s) => `<figure style="margin:0"><img width="${w}" src="data:image/png;base64,${s.png.toString('base64')}">
      <figcaption style="padding:6px">${s.label}</figcaption></figure>`).join('')}</body>`);
  await strip.waitForFunction(() => [...document.images].every((i) => i.complete));
  await strip.screenshot({ path: 'shots/player-filmstrip.png' });
  console.log('saved shots/player-filmstrip.png');
}, { beforeStart: (dbPath) => prefill(dbPath, PLACEMENTS), width: VIEW.width, height: VIEW.height });
