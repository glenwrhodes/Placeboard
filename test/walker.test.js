const { test } = require('node:test');
const assert = require('node:assert');
const { createWalker, botColor, BOT_COLORS } = require('../src/walker');
const { parseArgs } = require('../scripts/bots');

const walk = (seed, steps, size) => {
  const w = createWalker({ seed, size });
  return Array.from({ length: steps }, () => w.step());
};

test('a walker draws a connected line: each step moves to a neighbouring cell', () => {
  const path = walk(1, 2000);
  for (let i = 1; i < path.length; i++) {
    const dx = Math.abs(path[i].x - path[i - 1].x);
    const dy = Math.abs(path[i].y - path[i - 1].y);
    assert.ok(dx <= 1 && dy <= 1 && dx + dy > 0, `step ${i} moved by ${dx},${dy}`);
  }
});

test('a walker never leaves the board, even on a tiny one', () => {
  for (const size of [256, 12]) {
    for (const seed of [1, 2, 3, 99]) {
      for (const { x, y } of walk(seed, 5000, size)) {
        assert.ok(x >= 0 && y >= 0 && x < size && y < size, `(${x},${y}) on ${size}`);
      }
    }
  }
});

test('the same seed gives the same line; different seeds differ', () => {
  assert.deepStrictEqual(walk(42, 300), walk(42, 300));
  assert.notDeepStrictEqual(walk(42, 300), walk(43, 300));
});

test('a walker wanders rather than going straight or staying put', () => {
  const path = walk(7, 1000);
  const cells = new Set(path.map(({ x, y }) => `${x},${y}`));
  assert.ok(cells.size > 300, `visited ${cells.size} distinct cells`);
  let turns = 0;
  for (let i = 2; i < path.length; i++) {
    const d1 = [path[i - 1].x - path[i - 2].x, path[i - 1].y - path[i - 2].y].join();
    const d2 = [path[i].x - path[i - 1].x, path[i].y - path[i - 1].y].join();
    if (d1 !== d2) turns++;
  }
  assert.ok(turns > 100 && turns < 600, `${turns} turns in 1000 steps`);
});

test('bot colours skip white and light grey and cycle through the rest', () => {
  assert.ok(!BOT_COLORS.includes(0) && !BOT_COLORS.includes(1));
  const first = Array.from({ length: BOT_COLORS.length }, (_, i) => botColor(i));
  assert.strictEqual(new Set(first).size, BOT_COLORS.length, 'no repeats until all are used');
  assert.strictEqual(botColor(BOT_COLORS.length), botColor(0));
});

test('bot arguments: count, rate, seconds, seed and url', () => {
  const o = parseArgs(['20', '--rate', '5', '--seconds', '30', '--seed', '42', '--url', 'ws://x:1/ws']);
  assert.deepStrictEqual(o, { count: 20, rate: 5, seconds: 30, seed: 42, url: 'ws://x:1/ws' });
  assert.strictEqual(parseArgs([]).count, 10);
  assert.throws(() => parseArgs(['0']), /count/);
  assert.throws(() => parseArgs(['5', '--rate', '0']), /rate/);
  assert.throws(() => parseArgs(['--bogus']), /unknown/);
});
