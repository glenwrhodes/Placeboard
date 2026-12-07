// Shared steps for the browser checks: paint a small heart with the real
// mouse, and compare what the canvas shows with what was painted.

// A little heart (red) with a dark outline.
const HEART = [
  '.XX.XX.',
  'XRRXRRX',
  'XRRRRRX',
  'XRRRRRX',
  '.XRRRX.',
  '..XRX..',
  '...X...',
];
const COLOR = { X: 3, R: 4 }; // black outline, red fill

const boardSize = (page) => page.evaluate(() => board.size);

async function waitForBoard(page) {
  await page.waitForSelector('#board[data-ready="true"]', { timeout: 5000 });
}

// Paints the heart with its top-left cell at (ox, oy), plus a blue pixel in two
// corners. Returns the expected pixels as [x, y, colorIndex].
async function paintHeart(page, ox = 124, oy = 124) {
  const swatches = page.locator('#palette .swatch');
  const rect = await page.locator('#board').boundingBox();
  const size = await boardSize(page);
  const cellPx = rect.width / size;
  const clickCell = (x, y) =>
    page.mouse.click(rect.x + (x + 0.5) * cellPx, rect.y + (y + 0.5) * cellPx);

  const expected = [];
  for (const letter of ['X', 'R']) {
    await swatches.nth(COLOR[letter]).click();
    for (let r = 0; r < HEART.length; r++) {
      for (let c = 0; c < HEART[r].length; c++) {
        if (HEART[r][c] !== letter) continue;
        await clickCell(ox + c, oy + r);
        expected.push([ox + c, oy + r, COLOR[letter]]);
      }
    }
  }
  await swatches.nth(11).click();
  await clickCell(0, 0); expected.push([0, 0, 11]);
  await clickCell(size - 1, size - 1); expected.push([size - 1, size - 1, 11]);
  await page.mouse.move(rect.x + rect.width + 20, rect.y); // pointer off the board
  return { expected, rect, cellPx };
}

// Pixels where the canvas doesn't show the expected palette colour.
function canvasMismatches(page, expected) {
  return page.evaluate((expected) => {
    const ctx = document.getElementById('board').getContext('2d');
    const hex = (d) => '#' + [d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('');
    const bad = [];
    for (const [x, y, c] of expected) {
      const got = hex(ctx.getImageData(x, y, 1, 1).data);
      if (got !== window.Board.PALETTE[c]) bad.push({ x, y, want: window.Board.PALETTE[c], got });
    }
    return bad;
  }, expected);
}

// Waits (up to a few seconds) until every expected pixel is on the canvas.
async function waitForPixels(page, expected, timeoutMs = 3000) {
  const end = Date.now() + timeoutMs;
  let bad;
  do {
    bad = await canvasMismatches(page, expected);
    if (bad.length === 0) return [];
    await page.waitForTimeout(50);
  } while (Date.now() < end);
  return bad;
}

module.exports = { boardSize, waitForBoard, paintHeart, canvasMismatches, waitForPixels };
