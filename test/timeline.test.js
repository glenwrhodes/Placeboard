const { test } = require('node:test');
const assert = require('node:assert');
const { encodeHistory, decodeHistory } = require('../public/history');
const { createTimeline, MAX_SNAPSHOTS } = require('../public/timeline');
const { createWalker } = require('../src/walker');

// A history of `n` wandering-line placements on a `size` board.
function makeHistory(n, size = 64) {
  const w = createWalker({ seed: 5, size });
  const data = { size, xs: [], ys: [], colors: [], times: [] };
  for (let i = 0; i < n; i++) {
    const { x, y } = w.step();
    data.xs.push(x); data.ys.push(y); data.colors.push(1 + (i % 15)); data.times.push(1_000_000 + i * 1500);
  }
  const u8 = encodeHistory(data);
  return { data, history: decodeHistory(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength)) };
}

// The board after the first `k` placements, the slow obvious way.
function boardAt(data, k) {
  const cells = new Uint8Array(data.size * data.size);
  for (let i = 0; i < k; i++) cells[data.ys[i] * data.size + data.xs[i]] = data.colors[i];
  return cells;
}

test('seeking anywhere, forwards or backwards, gives exactly the board at that point', () => {
  const { data, history } = makeHistory(5000);
  const tl = createTimeline(history, { every: 700 });
  assert.strictEqual(tl.index, 0);
  assert.ok(tl.cells.every((c) => c === 0), 'starts blank');
  for (const k of [10, 11, 3000, 2999, 0, 5000, 4999, 1400, 1401, 700, 699, 2500, 2600, 9999, -5]) {
    const r = tl.seek(k);
    const want = Math.max(0, Math.min(5000, k));
    assert.strictEqual(tl.index, want);
    assert.strictEqual(r.to, want);
    assert.deepStrictEqual(tl.cells, boardAt(data, want), `board at ${want}`);
  }
});

test('a small step forward reports just the new placements; a jump asks for a full redraw', () => {
  const { history } = makeHistory(5000);
  const tl = createTimeline(history, { every: 700 });
  tl.seek(100);
  assert.deepStrictEqual(tl.seek(150), { from: 100, to: 150, full: false });
  assert.strictEqual(tl.seek(40).full, true, 'backwards');
  assert.strictEqual(tl.seek(4000).full, true, 'far forwards');
});

test('at most 32 snapshots however long the history', () => {
  const { history } = makeHistory(200_000);
  const tl = createTimeline(history);
  assert.ok(tl.snapshotCount <= MAX_SNAPSHOTS, `${tl.snapshotCount} snapshots`);
  assert.strictEqual(createTimeline(makeHistory(100).history).snapshotCount, 1, 'a short history needs only the blank one');
});

test('the time shown is when the last placement on screen happened', () => {
  const { history } = makeHistory(10);
  const tl = createTimeline(history);
  assert.strictEqual(tl.timeAt(0), 1_000_000, 'before anything: the start');
  tl.seek(5);
  assert.strictEqual(tl.timeAt(), 1_000_000 + 6000, 'placement 5 was at +6 s (1.5 s apart, whole seconds)');
  const empty = createTimeline(makeHistory(0).history);
  assert.deepStrictEqual([empty.count, empty.seek(3).to, empty.timeAt()], [0, 0, 0]);
});
