// Browser check for saving: paint, reload, see the pixels; restart the real
// server process, reload, still see them.
// Usage: node tools/check-persist.js
const assert = require('node:assert');
const { withServerPage, ensureDir } = require('./browser');
const { waitForBoard, paintHeart, waitForPixels, canvasMismatches } = require('./paint-helpers');

withServerPage(async (page, { restartServer }) => {
  await waitForBoard(page);
  const { expected } = await paintHeart(page);
  assert.deepStrictEqual(await waitForPixels(page, expected), [], 'painted pixels confirmed by the server');
  console.log(`1. painted ${expected.length} pixels`);

  await page.reload();
  await waitForBoard(page);
  assert.deepStrictEqual(await canvasMismatches(page, expected), [], 'pixels still there after reload');
  ensureDir('shots/x');
  await page.screenshot({ path: 'shots/persist-after-reload.png' });
  console.log('2. reloaded the page: all pixels still there');

  await restartServer();
  await page.reload();
  await waitForBoard(page);
  assert.deepStrictEqual(await canvasMismatches(page, expected), [], 'pixels still there after server restart');
  await page.screenshot({ path: 'shots/persist-after-restart.png' });
  console.log('3. restarted the server and reloaded: all pixels still there');
  assert.strictEqual(await page.locator('#status').isHidden(), true, 'no status pill once connected');
}, { env: { BOARD_SIZE: '256' } }); // painting checks don't need the giant board
