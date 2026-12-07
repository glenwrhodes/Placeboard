const { test } = require('node:test');
const assert = require('node:assert');
const V = require('../public/view');

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} vs ${b}`);

test('fitView centres the board and fills 92% of the shorter side', () => {
  const v = V.fitView(1000, 600, 256);
  near(v.scale * 256, 552, 'board size');
  near(v.x, (1000 - 552) / 2, 'x');
  near(v.y, (600 - 552) / 2, 'y');
});

test('fitView can keep a strip at the top free for controls', () => {
  const v = V.fitView(500, 900, 256, 0.92, 60);
  near(v.scale * 256, 460, 'width is still the shorter side');
  near(v.y, 60 + (840 - 460) / 2, 'centred below the strip');
  const wide = V.fitView(1000, 600, 256, 0.92, 60);
  near(wide.scale * 256, 540 * 0.92, 'height minus the strip is the shorter side');
  assert.ok(wide.y >= 60, 'board starts below the strip');
});

test('zoomAt keeps the board point under the cursor fixed', () => {
  const v0 = V.fitView(1000, 800, 256);
  const [px, py] = [612.3, 401.7];
  const before = V.screenToBoard(v0, px, py);
  let v = v0;
  for (let i = 0; i < 10; i++) v = V.zoomAt(v, 1.3, px, py, v0.scale);
  const after = V.screenToBoard(v, px, py);
  near(after.x, before.x, 'board x under cursor');
  near(after.y, before.y, 'board y under cursor');
  assert.ok(v.scale > v0.scale * 10);
});

test('zoom is limited between the fitted size and MAX_SCALE', () => {
  const v0 = V.fitView(1000, 800, 256);
  const out = V.zoomAt(v0, 0.1, 500, 400, v0.scale);
  assert.strictEqual(out.scale, v0.scale, 'cannot zoom out past fit');
  assert.deepStrictEqual(out, v0, 'and nothing moves when the zoom is clamped');
  const deep = V.zoomAt(v0, 1000, 500, 400, v0.scale);
  assert.strictEqual(deep.scale, V.MAX_SCALE);
});

test('panBy moves the board by exactly the drag distance', () => {
  const v = V.panBy({ scale: 4, x: 10, y: 20 }, -35, 12.5);
  assert.deepStrictEqual(v, { scale: 4, x: -25, y: 32.5 });
});

test('clampView keeps part of the board on screen however far it is dragged', () => {
  const size = 256, w = 1000, h = 800;
  const zoomed = { scale: 20, x: 0, y: 0 }; // board is 5120px wide
  const farLeft = V.clampView({ ...zoomed, x: -99999, y: -99999 }, w, h, size);
  assert.strictEqual(farLeft.x + size * 20, 80, '80px of the right edge still visible');
  assert.strictEqual(farLeft.y + size * 20, 80);
  const farRight = V.clampView({ ...zoomed, x: 99999, y: 99999 }, w, h, size);
  assert.strictEqual(farRight.x, w - 80, '80px of the left edge still visible');
  assert.strictEqual(farRight.y, h - 80);
  const ok = { scale: 20, x: -300, y: -200 };
  assert.deepStrictEqual(V.clampView(ok, w, h, size), ok, 'a normal view is left alone');
});

test('wheelFactor: scrolling up zooms in, down zooms out, and lines/pages scale up', () => {
  assert.ok(V.wheelFactor(-100) > 1);
  assert.ok(V.wheelFactor(100) < 1);
  near(V.wheelFactor(-100) * V.wheelFactor(100), 1, 'in then out returns to the same zoom');
  near(V.wheelFactor(-3, 1), V.wheelFactor(-48), 'line mode');
  assert.ok(V.wheelFactor(-1e6) < 2, 'one huge wheel event cannot jump wildly');
});
