// Browser check for the cooldown, on a real server with a 5 s cooldown:
// - two quick clicks place only the first pixel; another visitor sees just that
// - the pill counts down "Next pixel in 5s" ... "1s", then "Ready"
// - the hover outline is faint while waiting, and a click then shakes the pill
// - a reload picks the countdown up where it was, and so does a server restart
// Usage: node tools/check-cooldown.js   (screenshots in shots/)
const assert = require('node:assert');
const { withServerPage, ensureDir, SLOW } = require('./browser');
const { waitForBoard, waitForPixels, canvasMismatches } = require('./paint-helpers');

const COOLDOWN_S = 5;

// Zooms in on the row the check paints, so the screenshots show it.
const zoomIn = (page) => page.evaluate(() => {
  const r = document.getElementById('stage').getBoundingClientRect();
  view = { scale: 30, x: r.width / 2 - 104 * 30, y: r.height / 2 - 100.5 * 30 };
  applyView();
});

async function cellCentre(page, x, y) {
  const rect = await page.locator('#board').boundingBox();
  const cellPx = rect.width / (await page.evaluate(() => board.size));
  return { px: rect.x + (x + 0.5) * cellPx, py: rect.y + (y + 0.5) * cellPx };
}
const clickCell = async (page, x, y) => { const { px, py } = await cellCentre(page, x, y); await page.mouse.click(px, py); };
const hoverCell = async (page, x, y) => { const { px, py } = await cellCentre(page, x, y); await page.mouse.move(px, py); };

const pill = (page) => page.locator('#cooldown');
const hoverOpacity = (page) => page.evaluate(() => getComputedStyle(document.getElementById('hover')).opacity);

// Records every text change of the pill, and every nudge, with times.
const recordPill = (page) => page.evaluate(() => {
  const el = document.getElementById('cooldown');
  const t0 = performance.now();
  window.__pill = [{ t: 0, text: el.textContent }];
  window.__nudges = 0;
  new MutationObserver(() => {
    const last = window.__pill.at(-1);
    if (el.textContent !== last.text) window.__pill.push({ t: Math.round(performance.now() - t0), text: el.textContent });
    if (el.classList.contains('nudge')) window.__nudges++;
  }).observe(el, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] });
});

withServerPage(async (page, { openPage, restartServer }) => {
  ensureDir('shots/x');
  await waitForBoard(page);
  const id = (await page.context().cookies()).find((c) => c.name === 'pb_id');
  assert.ok(id && id.httpOnly, 'page got an HttpOnly pb_id cookie');
  console.log('1. the page got a visitor cookie (pb_id, HttpOnly)');

  await zoomIn(page);
  await hoverCell(page, 108, 100);
  assert.strictEqual(await pill(page).innerText(), 'Ready');
  assert.strictEqual(await hoverOpacity(page), '1');
  await page.screenshot({ path: 'shots/cooldown-ready.png' });
  console.log('2. before painting: pill says "Ready", outline at full strength');

  await recordPill(page);
  const start = Date.now();
  await clickCell(page, 100, 100);
  await clickCell(page, 102, 100);
  assert.deepStrictEqual(await waitForPixels(page, [[100, 100, 3]]), [], 'first click painted');
  await hoverCell(page, 108, 100);
  await page.waitForTimeout(400); // give a wrongly accepted second pixel time to arrive
  assert.deepStrictEqual(await canvasMismatches(page, [[102, 100, 0]]), [], 'second click did not paint');
  assert.match(await pill(page).innerText(), /^Next pixel in [45]s$/);
  assert.strictEqual(await hoverOpacity(page), '0.35', 'outline faint while waiting');
  assert.ok(await page.evaluate(() => window.__nudges) >= 1, 'the second click shook the pill');
  await page.screenshot({ path: 'shots/cooldown-waiting.png' });
  console.log(`3. two quick clicks: (100,100) painted, (102,100) blank; pill "${await pill(page).innerText()}", outline faint, pill shook`);

  const other = await openPage();
  await waitForBoard(other);
  assert.deepStrictEqual(await canvasMismatches(other, [[100, 100, 3], [102, 100, 0]]), []);
  assert.strictEqual(await pill(other).innerText(), 'Ready', 'another visitor is not waiting');
  await other.close();
  console.log('4. another visitor sees only the first pixel, and their pill says "Ready"');

  await page.waitForFunction(() => document.getElementById('cooldown').textContent === 'Ready', null, { timeout: 7000 });
  const changes = await page.evaluate(() => window.__pill);
  const texts = changes.map((c) => c.text);
  assert.deepStrictEqual(texts, ['Ready', 'Next pixel in 5s', 'Next pixel in 4s', 'Next pixel in 3s', 'Next pixel in 2s', 'Next pixel in 1s', 'Ready']);
  const steps = changes.slice(2).map((c, i) => c.t - changes[i + 1].t);
  assert.ok(steps.every((ms) => Math.abs(ms - 1000) < 100 * SLOW), `one second per step: ${steps.join(', ')} ms`);
  assert.ok(Math.abs(Date.now() - start - COOLDOWN_S * 1000) < 700 * SLOW, 'Ready after about 5 s');
  assert.strictEqual(await hoverOpacity(page), '1', 'outline back to full strength');
  console.log(`5. the pill counted down: ${texts.join(' -> ')} (steps ${steps.join(', ')} ms)`);

  await clickCell(page, 104, 100);
  assert.deepStrictEqual(await waitForPixels(page, [[104, 100, 3]]), [], 'click when ready painted');
  await page.waitForTimeout(2000);
  await page.reload();
  await waitForBoard(page);
  const afterReload = await pill(page).innerText();
  assert.match(afterReload, /^Next pixel in [23]s$/, 'reload picks the countdown up where it was');
  await zoomIn(page);
  await recordPill(page);
  await clickCell(page, 106, 100);
  await page.waitForTimeout(400);
  assert.deepStrictEqual(await canvasMismatches(page, [[106, 100, 0]]), [], 'click during the wait after a reload painted nothing');
  assert.ok(await page.evaluate(() => window.__nudges) >= 1, 'and shook the pill');
  console.log(`6. painted (104,100), reloaded 2 s later: pill "${afterReload}"; a click then placed nothing`);

  await page.waitForFunction(() => document.getElementById('cooldown').textContent === 'Ready', null, { timeout: 5000 });
  await clickCell(page, 106, 100);
  assert.deepStrictEqual(await waitForPixels(page, [[106, 100, 3]]), [], 'click once ready painted');
  console.log('7. once "Ready", the next click paints (106,100)');

  // The server restarts mid-wait: the page reconnects and is still waiting.
  await restartServer();
  await waitForBoard(page);
  const afterRestart = await pill(page).innerText();
  // Still counting down (a reset cooldown would say "Ready"). How far down
  // depends on how quickly the server came back.
  assert.match(afterRestart, /^Next pixel in [1-5]s$/, 'a restart does not reset the cooldown');
  await zoomIn(page);
  await clickCell(page, 108, 100);
  await page.waitForTimeout(400);
  assert.deepStrictEqual(await canvasMismatches(page, [[108, 100, 0]]), [], 'click straight after the restart painted nothing');
  console.log(`8. the server restarted mid-wait: the page came back with "${afterRestart}" and a click placed nothing`);
  console.log('saved shots/cooldown-ready.png and shots/cooldown-waiting.png');
}, { env: { BOARD_SIZE: '256', COOLDOWN_SECONDS: String(COOLDOWN_S) } });
