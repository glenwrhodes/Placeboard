const { test } = require('node:test');
const assert = require('node:assert');
const Board = require('../public/board');
const { openStore } = require('../src/store');
const { createGame } = require('../src/game');

test('a valid placement is saved and changes the board', () => {
  const store = openStore(':memory:');
  const game = createGame({ store, size: 256 });
  const r = game.place('u1', 10, 20, 4, 1000);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual({ ...r.placement, id: undefined }, { id: undefined, x: 10, y: 20, color: 4 });
  assert.strictEqual(Board.getPixel(game.board, 10, 20), 4);
  assert.strictEqual(store.countPlacements(), 1);
});

test('invalid placements are rejected and not saved', () => {
  const store = openStore(':memory:');
  const game = createGame({ store, size: 256 });
  assert.deepStrictEqual(game.place('u', 256, 0, 1), { ok: false, reason: 'bad-cell' });
  assert.deepStrictEqual(game.place('u', 0, -1, 1), { ok: false, reason: 'bad-cell' });
  assert.deepStrictEqual(game.place('u', '1', 0, 1), { ok: false, reason: 'bad-cell' });
  assert.deepStrictEqual(game.place('u', 0, 0, 16), { ok: false, reason: 'bad-color' });
  assert.deepStrictEqual(game.place('u', 0, 0, undefined), { ok: false, reason: 'bad-color' });
  assert.strictEqual(store.countPlacements(), 0);
  assert.ok(game.board.cells.every((c) => c === 0));
});

test('a new game rebuilds the board from the log, last placement wins', () => {
  const store = openStore(':memory:');
  const g1 = createGame({ store, size: 256 });
  g1.place('a', 5, 5, 4);
  g1.place('b', 5, 5, 11); // painted over
  g1.place('a', 0, 255, 7);
  const g2 = createGame({ store, size: 256 });
  assert.strictEqual(Board.getPixel(g2.board, 5, 5), 11);
  assert.strictEqual(Board.getPixel(g2.board, 0, 255), 7);
  assert.deepStrictEqual(g2.snapshot(), g1.snapshot());
});

test('snapshot is one byte per cell, row by row', () => {
  const game = createGame({ store: openStore(':memory:'), size: 256 });
  game.place('u', 3, 2, 9);
  const snap = game.snapshot();
  assert.strictEqual(snap.length, 256 * 256);
  assert.strictEqual(snap[2 * 256 + 3], 9);
});
