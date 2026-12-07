// Browser check for live sync: two separate visitors' pages side by side.
// Paint in one, the pixels appear in the other without a reload, and back.
// Usage: node tools/check-sync.js
const assert = require('node:assert');
const { withServerPage, ensureDir } = require('./browser');
const { waitForBoard, paintHeart, waitForPixels } = require('./paint-helpers');

const SIZE = { width: 760, height: 640 };

// Time from a click in `from` until the pixel shows on `to`'s canvas.
async function timeOnePixel(from, to, x, y, colorIndex) {
  await from.locator('#palette .swatch').nth(colorIndex).click();
  const rect = await from.locator('#board').boundingBox();
  const cell = rect.width / (await to.evaluate(() => board.size));
  const want = await to.evaluate((c) => window.Board.PALETTE[c], colorIndex);
  const started = Date.now();
  await from.mouse.click(rect.x + (x + 0.5) * cell, rect.y + (y + 0.5) * cell);
  await to.waitForFunction(([x, y, want]) => {
    const d = document.getElementById('board').getContext('2d').getImageData(x, y, 1, 1).data;
    return '#' + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('') === want;
  }, [x, y, want], { polling: 'raf', timeout: 3000 });
  return Date.now() - started;
}

withServerPage(async (a, { openPage }) => {
  await a.setViewportSize(SIZE);
  const b = await openPage(SIZE);
  await Promise.all([waitForBoard(a), waitForBoard(b)]);
  const loadsBefore = await Promise.all([a, b].map((p) => p.evaluate(() => performance.getEntriesByType('navigation').length)));

  const ms1 = await timeOnePixel(a, b, 60, 60, 8);
  console.log(`1. one pixel A -> B in ${ms1} ms`);
  const ms2 = await timeOnePixel(b, a, 196, 60, 12);
  console.log(`2. one pixel B -> A in ${ms2} ms`);

  // A draws a heart on the left; it should appear on B.
  const left = await paintHeart(a, 70, 124);
  assert.deepStrictEqual(await waitForPixels(b, left.expected), [], 'A\'s heart shows on B');
  console.log(`3. A painted ${left.expected.length} pixels; all appeared on B`);

  // B draws a heart on the right; it should appear on A.
  const right = await paintHeart(b, 180, 124);
  assert.deepStrictEqual(await waitForPixels(a, right.expected), [], 'B\'s heart shows on A');
  console.log(`4. B painted ${right.expected.length} pixels; all appeared on A`);

  // Both canvases are identical, pixel for pixel, and neither page reloaded.
  const pixelsOf = (p) => p.evaluate(() => {
    const d = document.getElementById('board').getContext('2d').getImageData(0, 0, board.size, board.size).data;
    let h = 0;
    for (let i = 0; i < d.length; i++) h = (h * 31 + d[i]) >>> 0;
    return h;
  });
  assert.strictEqual(await pixelsOf(a), await pixelsOf(b), 'both boards identical');
  const loadsAfter = await Promise.all([a, b].map((p) => p.evaluate(() => performance.getEntriesByType('navigation').length)));
  assert.deepStrictEqual(loadsAfter, loadsBefore, 'no reloads');
  console.log('5. both boards are identical, pixel for pixel, with no reloads');

  // Side-by-side picture of the two pages.
  ensureDir('shots/x');
  const [shotA, shotB] = await Promise.all([a.screenshot(), b.screenshot()]);
  const composer = await openPage({ width: SIZE.width * 2 + 8, height: SIZE.height });
  await composer.setContent(`<body style="margin:0;display:flex;gap:8px;background:#444">
    <img src="data:image/png;base64,${shotA.toString('base64')}">
    <img src="data:image/png;base64,${shotB.toString('base64')}"></body>`);
  await composer.waitForFunction(() => [...document.images].every((i) => i.complete));
  await composer.screenshot({ path: 'shots/sync-side-by-side.png' });
  console.log('saved shots/sync-side-by-side.png');
}, { env: { BOARD_SIZE: '256' } }); // painting checks don't need the giant board
