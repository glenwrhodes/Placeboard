// Browser check for the heatmap: a long history (2 million placements by
// 200 wandering bots) plus live bots, then Heatmap. Checks that the canvas
// shows every square's count in the scale's colour, that live pixels keep
// adding to the counts, the busiest square and its hover count, that clicks
// don't paint, and that Heatmap, Esc and Timelapse all leave it cleanly.
// Usage: node tools/check-heatmap.js [placements] [live bots]
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const { withServerPage, ensureDir } = require('./browser');
const { waitForBoard } = require('./paint-helpers');
const { prefill } = require('./prefill');

const PLACEMENTS = Number(process.argv[2]) || 2_000_000;
const BOTS = Number(process.argv[3]) || 40;
const VIEW = { width: 1100, height: 800 };

// Squares where the canvas isn't the colour of their count on the current
// scale (or, for 'live', isn't the live board's colour).
const canvasDiff = (page, which) => page.evaluate((which) => {
  const d = document.getElementById('board').getContext('2d').getImageData(0, 0, board.size, board.size).data;
  const px = new Uint32Array(d.buffer);
  let diff = 0;
  for (let i = 0; i < px.length; i++) {
    const want = which === 'heat' ? heat.rgba32[heat.counts[i]] : RGBA32[board.cells[i]];
    if (px[i] !== want) diff++;
  }
  return diff;
}, which);

const heatState = (page) => page.evaluate(() => heat && {
  sum: heat.counts.reduce((a, b) => a + b, 0),
  painted: heat.counts.reduce((a, c) => a + (c > 0 ? 1 : 0), 0),
  max: heat.max,
  hot: heat.hot,
  size: board.size,
});

withServerPage(async (page, { url, openPage }) => {
  ensureDir('shots/x');
  await page.setViewportSize(VIEW);
  await waitForBoard(page);
  const port = new URL(url).port;
  const bots = spawn('npm', ['run', 'bots', '--', String(BOTS), '--rate', '10', '--seed', '9',
    '--seconds', '40', '--url', `ws://localhost:${port}/ws`], { shell: true, windowsHide: true });
  const botsDone = new Promise((r) => bots.on('exit', r));
  const shots = [];
  const shot = async (label) => shots.push({ label, png: await page.screenshot({ path: `shots/heatmap-${shots.length}.png` }) });

  try {
    await page.waitForTimeout(4000);
    await shot('the board');

    // 1. Heatmap on.
    let t = Date.now();
    await page.click('#heatmap');
    await page.waitForSelector('#board[data-heatmap="on"]', { timeout: 20000 });
    const openMs = Date.now() - t;
    const h1 = await heatState(page);
    assert.ok(h1.sum >= PLACEMENTS, `counts cover the history (${h1.sum})`);
    assert.strictEqual(await canvasDiff(page, 'heat'), 0, 'every square shows its count');
    const legend = (await page.locator('#heat-legend').innerText()).replace(/\s+/g, ' ');
    const hot = { x: h1.hot % h1.size, y: Math.floor(h1.hot / h1.size) };
    console.log(`1. Heatmap on in ${openMs} ms: ${h1.sum.toLocaleString('en')} paints over ` +
      `${h1.painted.toLocaleString('en')} squares, busiest (${hot.x}, ${hot.y}) at ${h1.max}×; every square the right colour`);
    console.log(`   legend: "${legend}"`);
    const parts = await page.evaluate(() => ['download', 'decode', 'count', 'draw']
      .map((n) => `${n} ${Math.round(performance.getEntriesByName(`pb:heat-${n}`)[0].duration)} ms`).join(', '));
    console.log(`   where the time went: ${parts}`);
    await page.mouse.move(VIEW.width - 5, 5);
    await shot('Heatmap');

    // 2. Live pixels keep counting.
    await page.waitForTimeout(2000);
    const h2 = await heatState(page);
    assert.ok(h2.sum > h1.sum + BOTS * 10, `live pixels add to the counts (${h1.sum} → ${h2.sum})`);
    assert.strictEqual(await canvasDiff(page, 'heat'), 0, 'still every square the right colour');
    console.log(`2. live: ${(h2.sum - h1.sum).toLocaleString('en')} paints added in 2 s, canvas still exact`);

    // 3. Zoom in on the busiest square; hovering it shows its count.
    await page.evaluate(({ x, y }) => {
      const r = document.getElementById('stage').getBoundingClientRect();
      view = { scale: 8, x: r.width / 2 - (x + 0.5) * 8, y: r.height / 2 - (y + 0.5) * 8 };
      applyView();
    }, hot);
    const box = await page.locator('#stage').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const now = await page.evaluate((i) => heat.counts[i], h1.hot);
    const coords = await page.locator('#coords').innerText();
    assert.strictEqual(coords, `(${hot.x}, ${hot.y}) · painted ${now}×`);
    await shot(`zoomed in on the busiest square`);
    console.log(`3. hovering the busiest square: "${coords}"`);

    // 4. A click on the heatmap paints nothing.
    await page.evaluate(() => {
      window.__placeSends = 0;
      const send = WebSocket.prototype.send;
      WebSocket.prototype.send = function (data) {
        if (typeof data === 'string' && data.includes('"place"')) window.__placeSends++;
        return send.call(this, data);
      };
    });
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    assert.strictEqual(await page.evaluate(() => window.__placeSends), 0);
    console.log('4. a click on the heatmap sent nothing');

    // 5. Off again: the live board, with everything the bots drew meanwhile.
    await page.click('#heatmap');
    assert.strictEqual(await page.evaluate(() => heat), null);
    assert.strictEqual(await canvasDiff(page, 'live'), 0, 'back to the live board');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); // back over the board
    assert.match(await page.locator('#coords').innerText(), /^\(\d+, \d+\)$/, 'plain coordinates again');
    console.log('5. Heatmap off: the live board is back, exact');

    // 6. Esc leaves it; Timelapse switches it off.
    await page.click('#heatmap');
    await page.waitForSelector('#board[data-heatmap="on"]');
    await page.keyboard.press('Escape');
    assert.strictEqual(await page.evaluate(() => heat), null, 'Esc');
    await page.click('#heatmap');
    await page.waitForSelector('#board[data-heatmap="on"]');
    await page.click('#timelapse');
    await page.waitForSelector('#board[data-replay]', { timeout: 20000 });
    assert.strictEqual(await page.evaluate(() => heat), null, 'Timelapse turned it off');
    assert.strictEqual(await page.getAttribute('#heatmap', 'aria-pressed'), 'false');
    await page.keyboard.press('Escape');
    console.log('6. Esc leaves the heatmap, and Timelapse switches it off');

    // 7. With the bots stopped: how many live paints did the counts miss?
    await botsDone;
    await page.waitForTimeout(6000); // past the server's 5 s history reuse
    await page.click('#heatmap');
    await page.waitForSelector('#board[data-heatmap="on"]');
    const exact = await heatState(page);
    const serverTotal = await page.evaluate(async () => History.decodeHistory(await (await fetch('api/history')).arrayBuffer()).count);
    assert.strictEqual(exact.sum, serverTotal, 'a fresh heatmap counts every placement');
    console.log(`7. bots done: a fresh heatmap counts all ${serverTotal.toLocaleString('en')} placements exactly`);

    const w = VIEW.width / 2;
    const strip = await openPage({ width: 2 * w + 8, height: 2 * (VIEW.height / 2 + 32) + 8 });
    await strip.setContent(`<body style="margin:0;display:grid;grid-template-columns:repeat(2,${w}px);gap:8px;background:#000;color:#ccc;font:14px system-ui">
      ${shots.map((s) => `<figure style="margin:0"><img width="${w}" src="data:image/png;base64,${s.png.toString('base64')}">
        <figcaption style="padding:6px">${s.label}</figcaption></figure>`).join('')}</body>`);
    await strip.waitForFunction(() => [...document.images].every((i) => i.complete));
    await strip.screenshot({ path: 'shots/heatmap-filmstrip.png' });
    console.log('saved shots/heatmap-filmstrip.png');
  } finally {
    if (bots.exitCode === null) spawnSync('taskkill', ['/pid', String(bots.pid), '/T', '/F'], { windowsHide: true });
  }
}, { beforeStart: (dbPath) => prefill(dbPath, PLACEMENTS), width: VIEW.width, height: VIEW.height });
