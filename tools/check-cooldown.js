// Browser check for the cooldown: two quick clicks place only the first pixel,
// another visitor sees just that one, a reload doesn't skip the wait, and
// once the cooldown is over the next click works.
// Usage: node tools/check-cooldown.js
const assert = require('node:assert');
const { withServerPage, ensureDir } = require('./browser');
const { waitForBoard, waitForPixels, canvasMismatches } = require('./paint-helpers');

const COOLDOWN_S = 5;

async function clickCell(page, x, y) {
  const rect = await page.locator('#board').boundingBox();
  const cellPx = rect.width / (await page.evaluate(() => board.size));
  await page.mouse.click(rect.x + (x + 0.5) * cellPx, rect.y + (y + 0.5) * cellPx);
}

withServerPage(async (page, { openPage }) => {
  await waitForBoard(page);
  const cookies = await page.context().cookies();
  const id = cookies.find((c) => c.name === 'pb_id');
  assert.ok(id && id.httpOnly, 'page got an HttpOnly pb_id cookie');
  console.log('1. the page got a visitor cookie (pb_id, HttpOnly)');

  const start = Date.now();
  await clickCell(page, 100, 100);
  await clickCell(page, 102, 100);
  assert.deepStrictEqual(await waitForPixels(page, [[100, 100, 3]]), [], 'first click painted');
  await page.waitForTimeout(500); // give a wrongly accepted second pixel time to arrive
  assert.deepStrictEqual(await canvasMismatches(page, [[102, 100, 0]]), [], 'second click did not paint');
  console.log(`2. two clicks ${Date.now() - start} ms apart: (100,100) painted, (102,100) still blank`);

  const other = await openPage();
  await waitForBoard(other);
  assert.deepStrictEqual(await canvasMismatches(other, [[100, 100, 3], [102, 100, 0]]), []);
  console.log('3. another visitor sees only the first pixel');

  await page.reload();
  await waitForBoard(page);
  await clickCell(page, 104, 100);
  await page.waitForTimeout(500);
  assert.deepStrictEqual(await canvasMismatches(page, [[104, 100, 0]]), [], 'reload did not skip the cooldown');
  console.log('4. after a reload, a click inside the cooldown still places nothing');

  const left = start + COOLDOWN_S * 1000 + 200 - Date.now();
  if (left > 0) await page.waitForTimeout(left);
  await clickCell(page, 106, 100);
  assert.deepStrictEqual(await waitForPixels(page, [[106, 100, 3]]), [], 'click after the cooldown painted');
  console.log(`5. ${COOLDOWN_S} s later the next click paints (106,100)`);

  // Zoom in on the row so the screenshot shows painted, blank, blank, painted.
  await page.evaluate(() => {
    const r = document.getElementById('stage').getBoundingClientRect();
    view = { scale: 40, x: r.width / 2 - 103 * 40, y: r.height / 2 - 100.5 * 40 };
    applyView();
  });
  await page.mouse.move(5, 5);
  ensureDir('shots/x');
  await page.screenshot({ path: 'shots/cooldown.png' });
  console.log('saved shots/cooldown.png');
}, { env: { BOARD_SIZE: '256', COOLDOWN_SECONDS: String(COOLDOWN_S) } });
