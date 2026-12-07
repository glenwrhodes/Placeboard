const { test } = require('node:test');
const assert = require('node:assert');
const { encodeHistory, decodeHistory } = require('../public/history');
const { UNPAINTED, RAMP, countPaints, heatLevel, rampColor, heatColors, hottest, midCount } = require('../public/heatmap');

const historyOf = (points, size = 16) => {
  const u8 = encodeHistory({
    size, xs: points.map((p) => p[0]), ys: points.map((p) => p[1]), colors: points.map(() => 3), times: points.map(() => 0),
  });
  return decodeHistory(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength));
};
const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const hexRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

test('counts every time a square was painted, whatever the colour', () => {
  const counts = countPaints(historyOf([[1, 1], [2, 1], [1, 1], [1, 1], [15, 15]]), 16);
  assert.strictEqual(counts[1 * 16 + 1], 3);
  assert.strictEqual(counts[1 * 16 + 2], 1);
  assert.strictEqual(counts[15 * 16 + 15], 1);
  assert.strictEqual(counts.reduce((a, b) => a + b, 0), 5);
  assert.deepStrictEqual(hottest(counts), { index: 17, count: 3 });
  assert.deepStrictEqual(hottest(countPaints(historyOf([]), 16)), { index: 0, count: 0 });
});

test('the scale is logarithmic: once at the bottom, the busiest at the top', () => {
  assert.strictEqual(heatLevel(0, 100), -1, 'never painted is off the ramp');
  assert.strictEqual(heatLevel(1, 100), 0);
  assert.strictEqual(heatLevel(10, 100), 0.5, '10 is halfway to 100');
  assert.strictEqual(heatLevel(100, 100), 1);
  assert.strictEqual(heatLevel(1, 1), 0, 'all painted once: all the bottom colour');
  assert.strictEqual(midCount(100), 10);
});

test('colours get brighter with every extra paint, and never-painted stands apart', () => {
  const colors = heatColors(500);
  assert.strictEqual(colors.length, 501);
  assert.deepStrictEqual(colors[0], hexRgb(UNPAINTED));
  assert.deepStrictEqual(colors[1], hexRgb(RAMP[0][1]));
  assert.deepStrictEqual(colors[500], hexRgb(RAMP.at(-1)[1]));
  // (Colours are whole numbers, so a step may lose a fraction of a point to rounding.)
  for (let c = 2; c <= 500; c++) {
    assert.ok(luminance(colors[c]) >= luminance(colors[c - 1]) - 0.5, `${c} at least as bright as ${c - 1}`);
  }
  assert.ok(luminance(colors[500]) > luminance(colors[1]) * 5, 'and much brighter at the top');
  assert.ok(luminance(colors[1]) > luminance(colors[0]) + 10, 'painted once is clearly not unpainted');
  assert.deepStrictEqual(rampColor(0.5), hexRgb('#b8325a'));
});
