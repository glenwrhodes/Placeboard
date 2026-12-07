// Browser check for the hover outline + x,y and the live "people here" count.
// One page + 20 bots should read 21.
// Usage: node tools/check-hover.js
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const { withServerPage, ensureDir } = require('./browser');
const { waitForBoard } = require('./paint-helpers');
const { PALETTE } = require('../public/board');

const BOTS = 20;
const BOT_SECONDS = 30;

const onlineCount = (page) => page.locator('#online').getAttribute('data-count').then(Number);
const waitOnline = (page, n) =>
  page.waitForFunction((n) => {
    const el = document.getElementById('online');
    return !el.hidden && el.dataset.count === String(n);
  }, n, { timeout: 8000 });

async function cellRect(page, x, y) {
  const r = await page.locator('#board').boundingBox();
  const s = r.width / (await page.evaluate(() => board.size));
  return { x: r.x + x * s, y: r.y + y * s, size: s };
}

// Colour of one screen pixel, as #rrggbb.
async function screenPixel(page, x, y) {
  const png = await page.screenshot({ clip: { x, y, width: 1, height: 1 } });
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, 1, 1).data;
    return '#' + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('');
  }, png.toString('base64'));
}

// The outline sits on the right square, and its ring is the selected colour.
async function checkOutline(page, x, y, colorIndex, what) {
  const cell = await cellRect(page, x, y);
  const box = await page.locator('#hover').boundingBox();
  assert.ok(box, `${what}: outline visible`);
  assert.ok(Math.abs(box.x - cell.x) < 0.6 && Math.abs(box.y - cell.y) < 0.6 && Math.abs(box.width - cell.size) < 0.6,
    `${what}: outline on square (${x},${y})`);
  assert.strictEqual(await page.locator('#hover').getAttribute('data-cell'), `${x},${y}`, `${what}: cell`);
  assert.strictEqual(await page.locator('#coords').textContent(), `(${x}, ${y})`, `${what}: coords text`);
  // 1px outside the square's left edge, halfway down: the coloured ring.
  const ring = await screenPixel(page, Math.floor(cell.x) - 1, Math.floor(cell.y + cell.size / 2));
  assert.strictEqual(ring, PALETTE[colorIndex], `${what}: ring colour`);
}

withServerPage(async (page, { url, openPage }) => {
  await waitForBoard(page);
  const port = new URL(url).port;
  ensureDir('shots/x');

  // ---- people here ----
  await waitOnline(page, 1);
  assert.match(await page.locator('#online').innerText(), /^1\s+person here$/);
  console.log('1. alone: "1 person here"');

  const bots = spawn('npm', ['run', 'bots', '--', String(BOTS), '--seconds', String(BOT_SECONDS), '--seed', '11',
    '--url', `ws://localhost:${port}/ws`], { shell: true, windowsHide: true });
  const botsDone = new Promise((r) => bots.on('exit', r));
  try {
    await waitOnline(page, BOTS + 1);
    assert.match(await page.locator('#online').innerText(), /^21\s+people here$/);
    console.log(`2. with ${BOTS} bots: "${(await page.locator('#online').innerText()).replace(/\s+/g, ' ')}"`);

    const second = await openPage();
    await waitForBoard(second);
    await Promise.all([waitOnline(page, BOTS + 2), waitOnline(second, BOTS + 2)]);
    await second.close();
    await waitOnline(page, BOTS + 1);
    console.log('3. a second page opened: both read 22; it closed: back to 21');

    // ---- hover outline ----
    const stage = await page.locator('#stage').boundingBox();
    const mid = { x: stage.x + stage.width / 2, y: stage.y + stage.height / 2 };
    await page.mouse.move(mid.x, mid.y);
    for (let i = 0; i < 10; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(20); }

    await page.locator('#palette .swatch').nth(13).click(); // pink
    const r0 = await page.locator('#board').boundingBox();
    const s0 = r0.width / (await page.evaluate(() => board.size));
    const middle = { x: Math.floor((mid.x - r0.x) / s0), y: Math.floor((mid.y - r0.y) / s0) };
    let cell = { x: middle.x - 8, y: middle.y + 2 };
    let at = await cellRect(page, cell.x, cell.y);
    await page.mouse.move(at.x + at.size / 2, at.y + at.size / 2);
    await checkOutline(page, cell.x, cell.y, 13, 'pink');
    await page.screenshot({ path: 'shots/hover-pink.png' });

    await page.locator('#palette .swatch').nth(10).click(); // sky blue
    cell = { x: middle.x - 5, y: middle.y };
    at = await cellRect(page, cell.x, cell.y);
    await page.mouse.move(at.x + at.size * 0.2, at.y + at.size * 0.8);
    await checkOutline(page, cell.x, cell.y, 10, 'sky blue');
    console.log('4. outline sits on the square under the cursor in the selected colour, x,y shown; follows the mouse and colour changes');

    // Zooming with the cursor still: the same square stays outlined, at the new size.
    for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(20); }
    await checkOutline(page, cell.x, cell.y, 10, 'after zoom');
    console.log(`5. zoomed in with the mouse still: same square outlined at ${(await cellRect(page, 0, 0)).size.toFixed(1)}px`);

    // While dragging the outline hides; after the drag it's back under the cursor.
    const start = { x: stage.x + stage.width * 0.4, y: stage.y + stage.height * 0.4 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 60, start.y + 30, { steps: 6 });
    assert.strictEqual(await page.locator('#hover').isHidden(), true, 'hidden while dragging');
    await page.mouse.up();
    assert.strictEqual(await page.locator('#hover').isVisible(), true, 'back after the drag');
    console.log('6. outline hides during a drag and comes back after');

    // Off the board: zoom right out, then point at the dark margin.
    for (let i = 0; i < 30; i++) await page.mouse.wheel(0, 100);
    const boardBox = await page.locator('#board').boundingBox();
    await page.mouse.move(boardBox.x - 20, boardBox.y + 50);
    assert.strictEqual(await page.locator('#hover').isHidden(), true, 'no outline off the board');
    assert.strictEqual(await page.locator('#coords').isHidden(), true, 'no coords off the board');
    console.log('7. off the board: no outline and no x,y');

    // Picture for the video: zoomed into the middle with the outline showing.
    await page.mouse.move(mid.x, mid.y);
    for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(20); }
    await page.locator('#palette .swatch').nth(4).click();
    await page.mouse.move(mid.x + 7, mid.y + 5);
    await page.waitForTimeout(800);
    await page.screenshot({ path: 'shots/hover-21.png' });
    console.log(`saved shots/hover-21.png (online reads ${await onlineCount(page)})`);

    await botsDone;
    await waitOnline(page, 1);
    console.log('8. bots finished: back to "1 person here"');
  } finally {
    if (bots.exitCode === null) spawnSync('taskkill', ['/pid', String(bots.pid), '/T', '/F'], { windowsHide: true });
  }
});
