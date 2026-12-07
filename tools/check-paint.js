// Browser check for painting: picks colours from the palette, clicks cells,
// then verifies the board pixels and that the scaled-up board stays sharp.
// Usage: node tools/check-paint.js
const assert = require('node:assert');
const { withServerPage, ensureDir } = require('./browser');

// A little heart (red) with a dark outline drawn near the board centre.
const HEART = [
  '.XX.XX.',
  'XRRXRRX',
  'XRRRRRX',
  'XRRRRRX',
  '.XRRRX.',
  '..XRX..',
  '...X...',
];
const OX = 124, OY = 124; // top-left cell of the drawing
const COLOR = { X: 3, R: 4 }; // black outline, red fill

withServerPage(async (page) => {
  const swatches = page.locator('#palette .swatch');
  assert.strictEqual(await swatches.count(), 16, '16 swatches');

  const rect = await page.locator('#board').boundingBox();
  const cellPx = rect.width / 256;
  const clickCell = (x, y) =>
    page.mouse.click(rect.x + (x + 0.5) * cellPx, rect.y + (y + 0.5) * cellPx);

  const expected = [];
  for (const letter of ['X', 'R']) {
    await swatches.nth(COLOR[letter]).click();
    for (let r = 0; r < HEART.length; r++) {
      for (let c = 0; c < HEART[r].length; c++) {
        if (HEART[r][c] !== letter) continue;
        await clickCell(OX + c, OY + r);
        expected.push([OX + c, OY + r, COLOR[letter]]);
      }
    }
  }
  // Two corner pixels to check the edges map correctly.
  await swatches.nth(11).click();
  await clickCell(0, 0); expected.push([0, 0, 11]);
  await clickCell(255, 255); expected.push([255, 255, 11]);

  const selected = await page.locator('#palette .swatch.selected').getAttribute('data-color');
  assert.strictEqual(selected, '11', 'last clicked swatch is selected');

  // Read the canvas back and compare with the palette.
  const mismatches = await page.evaluate((expected) => {
    const ctx = document.getElementById('board').getContext('2d');
    const hex = (d) => '#' + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('');
    const bad = [];
    for (const [x, y, c] of expected) {
      const got = hex(ctx.getImageData(x, y, 1, 1).data);
      if (got !== window.Board.PALETTE[c]) bad.push({ x, y, want: window.Board.PALETTE[c], got });
    }
    const blank = hex(ctx.getImageData(50, 50, 1, 1).data);
    if (blank !== '#ffffff') bad.push({ x: 50, y: 50, want: '#ffffff', got: blank });
    return bad;
  }, expected);
  assert.deepStrictEqual(mismatches, [], 'canvas pixels match what was painted');
  console.log(`painted ${expected.length} pixels, all correct on the canvas`);

  ensureDir('shots/x');
  await page.mouse.move(rect.x + rect.width + 20, rect.y); // keep the pointer off the board
  await page.screenshot({ path: 'shots/step2-paint.png' });

  // Sharpness: screenshot the heart up close and count distinct colours.
  // Pixelated scaling gives only white, black and red; smoothing adds in-between shades.
  const clip = {
    x: rect.x + (OX - 1) * cellPx, y: rect.y + (OY - 1) * cellPx,
    width: 9 * cellPx, height: 9 * cellPx,
  };
  const png = await page.screenshot({ path: 'shots/step2-zoom.png', clip });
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
  console.log('saved shots/step2-paint.png and shots/step2-zoom.png');
});
