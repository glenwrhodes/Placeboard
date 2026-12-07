// Browser check for painting: picks colours from the palette, clicks cells,
// then verifies the board pixels and that the scaled-up board stays sharp.
// Usage: node tools/check-paint.js
const assert = require('node:assert');
const { withServerPage, ensureDir } = require('./browser');
const { waitForBoard, paintHeart, waitForPixels } = require('./paint-helpers');

const OX = 124, OY = 124;

withServerPage(async (page) => {
  await waitForBoard(page);
  assert.strictEqual(await page.locator('#palette .swatch').count(), 16, '16 swatches');

  const { expected, rect, cellPx } = await paintHeart(page, OX, OY);
  assert.deepStrictEqual(await waitForPixels(page, expected), [], 'canvas pixels match what was painted');
  const selected = await page.locator('#palette .swatch.selected').getAttribute('data-color');
  assert.strictEqual(selected, '11', 'last clicked swatch is selected');
  console.log(`painted ${expected.length} pixels, all correct on the canvas`);

  ensureDir('shots/x');
  await page.screenshot({ path: 'shots/paint.png' });

  // Sharpness: screenshot the heart up close and count distinct colours.
  // Pixelated scaling gives only white, black and red; smoothing adds in-between shades.
  const clip = {
    x: rect.x + (OX - 1) * cellPx, y: rect.y + (OY - 1) * cellPx,
    width: 9 * cellPx, height: 9 * cellPx,
  };
  const png = await page.screenshot({ path: 'shots/paint-zoom.png', clip });
  const colours = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + b64;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const seen = new Set();
    for (let i = 0; i < d.length; i += 4) seen.add(`${d[i]},${d[i + 1]},${d[i + 2]}`);
    return [...seen];
  }, png.toString('base64'));
  console.log(`zoomed screenshot colours: ${colours.length} (${colours.join(' | ')})`);
  assert.ok(colours.length <= 3, 'scaled-up pixels are sharp (no blended colours)');
  console.log('saved shots/paint.png and shots/paint-zoom.png');
}, { env: { BOARD_SIZE: '256' } }); // painting checks don't need the giant board
