// Browser check for zoom and pan, with 20 bots drawing the whole time.
// Zooms with the mouse wheel into bot 0's trail until each square is big,
// checks the square under the cursor never slides, watches the trail grow,
// then checks drag = pan (no pixel) and click = pixel.
// Usage: node tools/check-zoom.js
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const WebSocket = require('ws');
const { decodeSnapshot } = require('../src/snapshot');
const { withServerPage, ensureDir } = require('./browser');
const { waitForBoard } = require('./paint-helpers');
const { createWalker, botColor } = require('../src/walker');
const { MAX_SCALE } = require('../public/view');

const SEED = 7;
const BOTS = 20;
const SECONDS = 40;

const scaleOf = async (page) => Number(await page.locator('#board').getAttribute('data-scale'));
const sizeOf = (page) => page.evaluate(() => board.size);
const cellPx = async (page) => (await page.locator('#board').boundingBox()).width / (await sizeOf(page));

// Screen point at the centre of a board cell.
async function cellCentre(page, x, y) {
  const r = await page.locator('#board').boundingBox();
  const s = r.width / (await sizeOf(page));
  return { x: r.x + (x + 0.5) * s, y: r.y + (y + 0.5) * s };
}

// Board cell under a screen point.
async function cellAt(page, sx, sy) {
  const r = await page.locator('#board').boundingBox();
  const s = r.width / (await sizeOf(page));
  return { x: Math.floor((sx - r.x) / s), y: Math.floor((sy - r.y) / s) };
}

const painted = (page) => page.evaluate(() => { let n = 0; for (const c of board.cells) n += c !== 0; return n; });
const placeSends = (page) => page.evaluate(() => window.__placeSends);

// Every pixel of a screenshot is exactly a palette colour or the page
// background: true if nothing was blurred or blended.
async function onlyPaletteColours(page, png) {
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const allowed = new Set(window.Board.PALETTE);
    const hex = (i) => '#' + [d[i], d[i + 1], d[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('');
    const other = new Set();
    for (let i = 0; i < d.length; i += 4) if (!allowed.has(hex(i))) other.add(hex(i));
    return [...other];
  }, png.toString('base64'));
}

withServerPage(async (page, { url }) => {
  await waitForBoard(page);
  // Count 'place' messages the page sends, to tell clicks from drags.
  await page.evaluate(() => {
    window.__placeSends = 0;
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (typeof data === 'string' && data.includes('"place"')) window.__placeSends++;
      return send.call(this, data);
    };
  });
  const port = new URL(url).port;
  const bots = spawn('npm', ['run', 'bots', '--', String(BOTS), '--seconds', String(SECONDS), '--seed', String(SEED),
    '--url', `ws://localhost:${port}/ws`], { shell: true, windowsHide: true });
  const botsDone = new Promise((r) => bots.on('exit', r));

  try {
    ensureDir('shots/x');
    const fitScale = await scaleOf(page);
    console.log(`start: ${fitScale.toFixed(2)} screen px per square`);

    // Follow one bot: a colour no other bot shares (with 20 bots and 14
    // colours, bots 6-13), starting nearest the middle. Its path is known from
    // the seed, the same way the bot script makes it.
    const SIZE = await sizeOf(page);
    const pathOf = (i) => { const w = createWalker({ seed: SEED + i * 7919, size: SIZE }); return Array.from({ length: 600 }, () => w.step()); };
    const candidates = [6, 7, 8, 9, 10, 11, 12, 13].map((i) => ({ i, path: pathOf(i), color: botColor(i) }));
    const dist = (p) => Math.hypot(p.x - SIZE / 2, p.y - SIZE / 2);
    const bot = candidates.sort((a, b) => dist(a.path[0]) - dist(b.path[0]))[0];
    await page.waitForTimeout(bot.i * 150 + 3500); // it joins late; let its line grow

    // The head of its line: the furthest point along its path drawn in its colour.
    const cells = await page.evaluate(() => Array.from(board.cells));
    let head = 0;
    bot.path.forEach((p, k) => { if (cells[p.y * SIZE + p.x] === bot.color) head = k; });
    const target = bot.path[head];
    const stage0 = await page.locator('#stage').boundingBox();
    const centre = { x: stage0.x + stage0.width / 2, y: stage0.y + stage0.height / 2 };

    // Drag the head to the middle of the screen first.
    const headAt = await cellCentre(page, target.x, target.y);
    await page.mouse.move(headAt.x, headAt.y);
    await page.mouse.down();
    await page.mouse.move(centre.x, centre.y, { steps: 10 });
    await page.mouse.up();
    console.log(`following bot ${bot.i} (colour ${bot.color}); its line's head is at square (${target.x},${target.y})`);

    // 1. Wheel-zoom toward that square; it must stay under the cursor.
    const exact = await cellCentre(page, target.x, target.y);
    assert.ok(Math.hypot(exact.x - centre.x, exact.y - centre.y) < 3, 'drag brought the head to the middle');
    // Mouse events land on whole pixels, and zoomed out a square can be under
    // 1px, so the square that must stay put is the one under the real pointer.
    const at = { x: Math.round(exact.x), y: Math.round(exact.y) };
    await page.mouse.move(at.x, at.y);
    const anchor = await cellAt(page, at.x, at.y);
    assert.ok(Math.abs(anchor.x - target.x) <= 1 && Math.abs(anchor.y - target.y) <= 1, 'pointer is on the head of the line');
    let steps = 0;
    while ((await scaleOf(page)) < MAX_SCALE && steps < 60) {
      await page.mouse.wheel(0, -100);
      await page.waitForTimeout(30);
      steps++;
      const under = await cellAt(page, at.x, at.y);
      assert.deepStrictEqual(under, anchor, `square under the cursor after wheel step ${steps}`);
    }
    assert.strictEqual(await scaleOf(page), MAX_SCALE, 'reached full zoom');
    assert.ok(Math.abs((await cellPx(page)) - MAX_SCALE) < 0.01, `each square is ${MAX_SCALE}px`);
    console.log(`1. ${steps} wheel steps: ${MAX_SCALE}px squares, and square (${anchor.x},${anchor.y}) stayed under the cursor every step`);

    await page.screenshot({ path: 'shots/zoom-max.png' });
    const stage = await page.locator('#stage').boundingBox();
    // Only the board's squares are being judged, so hide the overlays (pills, hover outline).
    const overlays = (v) => page.evaluate((v) => {
      for (const id of ['online', 'coords', 'hover', 'status']) document.getElementById(id).style.visibility = v;
    }, v);
    await overlays('hidden');
    const boardOnly = await page.screenshot({ clip: { x: stage.x, y: stage.y, width: stage.width, height: stage.height } });
    await overlays('');
    const odd = await onlyPaletteColours(page, boardOnly);
    assert.deepStrictEqual(odd, [], 'zoomed board has only exact palette colours (sharp, no blur)');
    console.log('2. zoomed-in board is sharp: every screen pixel is an exact palette colour');

    // 3. Zoom back out a bit and watch the trails keep growing while zoomed.
    for (let i = 0; i < 9; i++) { await page.mouse.wheel(0, 100); await page.waitForTimeout(30); }
    const midScale = await scaleOf(page);
    const frames = [];
    for (let i = 0; i < 3; i++) {
      const n = await painted(page);
      frames.push(n);
      await page.screenshot({ path: `shots/zoom-live-${i + 1}.png` });
      if (i < 2) await page.waitForTimeout(3000);
    }
    assert.ok(frames[0] < frames[1] && frames[1] < frames[2], `board keeps filling while zoomed: ${frames}`);
    console.log(`3. at ${midScale.toFixed(1)}px squares the bots kept drawing: ${frames.join(' -> ')} painted squares`);

    // 4. Drag pans by exactly the mouse movement and places nothing.
    const before = await page.locator('#board').boundingBox();
    const sendsBefore = await placeSends(page);
    const from = { x: stage.x + stage.width * 0.6, y: stage.y + stage.height * 0.6 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x - 150, from.y - 90, { steps: 12 });
    await page.mouse.up();
    const after = await page.locator('#board').boundingBox();
    assert.ok(Math.abs(after.x - before.x + 150) < 0.5 && Math.abs(after.y - before.y + 90) < 0.5,
      `board moved by the drag (${(after.x - before.x).toFixed(1)}, ${(after.y - before.y).toFixed(1)})`);
    assert.strictEqual(await placeSends(page), sendsBefore, 'a drag places no pixel');
    console.log('4. dragging 150,90 moved the board exactly 150,90 and placed nothing');

    // 5. A click places a pixel at the square clicked, even zoomed and panned;
    //    a tiny wobble (3px) still counts as a click.
    await page.locator('#palette .swatch').nth(13).click();
    const spot = { x: stage.x + stage.width * 0.5, y: stage.y + stage.height * 0.45 };
    const cell = await cellAt(page, spot.x, spot.y);
    await page.mouse.move(spot.x, spot.y);
    await page.mouse.down();
    await page.mouse.move(spot.x + 3, spot.y + 1);
    await page.mouse.up();
    assert.strictEqual(await placeSends(page), sendsBefore + 1, 'a click with a small wobble places one pixel');
    // The pixel goes to the square where the press started, not where it ended.
    await page.waitForFunction(([x, y]) => board.cells[y * board.size + x] === 13, [cell.x, cell.y], { timeout: 2000 });
    await page.screenshot({ path: 'shots/zoom-click.png' });
    console.log(`5. a click at square (${cell.x},${cell.y}) placed a pink pixel there`);

    // 6. After the bots stop, the page still matches the server exactly.
    await botsDone;
    await page.waitForTimeout(300);
    const server = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://localhost:${port}/ws`);
      let size;
      ws.on('message', (d, isBinary) => {
        if (!isBinary) { const m = JSON.parse(d); if (m.type === 'board') size = m.size; return; }
        resolve(Buffer.from(decodeSnapshot(Buffer.from(d), size)));
        ws.close();
      });
      ws.once('error', reject);
    });
    const pageCells = await page.evaluate(() => Array.from(board.cells));
    assert.ok(pageCells.every((c, i) => c === server[i]), 'page board matches server board');
    console.log(`6. bots done: page and server boards identical (${server.filter((c) => c).length} painted squares)`);
  } finally {
    if (bots.exitCode === null) spawnSync('taskkill', ['/pid', String(bots.pid), '/T', '/F'], { windowsHide: true });
  }
});
