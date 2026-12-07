const { test } = require('node:test');
const assert = require('node:assert');
const Board = require('../public/board');

test('palette has 16 distinct hex colours with white as blank', () => {
  assert.strictEqual(Board.PALETTE.length, 16);
  assert.strictEqual(new Set(Board.PALETTE).size, 16);
  for (const c of Board.PALETTE) assert.match(c, /^#[0-9a-f]{6}$/);
  assert.strictEqual(Board.PALETTE[0], '#ffffff');
});

test('default board is 1024x1024; any size can be made, blank', () => {
  assert.strictEqual(Board.createBoard().size, 1024);
  const b = Board.createBoard(256);
  assert.strictEqual(b.size, 256);
  assert.strictEqual(b.cells.length, 256 * 256);
  assert.ok(b.cells.every((c) => c === 0));
});

test('setPixel stores a colour that getPixel reads back', () => {
  const b = Board.createBoard(256);
  assert.strictEqual(Board.setPixel(b, 10, 20, 4), true);
  assert.strictEqual(Board.getPixel(b, 10, 20), 4);
  assert.strictEqual(Board.getPixel(b, 20, 10), 0, 'x and y are not swapped');
  assert.strictEqual(Board.setPixel(b, 255, 255, 15), true);
  assert.strictEqual(Board.getPixel(b, 255, 255), 15);
});

test('setPixel rejects cells off the board and bad colours', () => {
  const b = Board.createBoard(256);
  for (const [x, y] of [[-1, 0], [0, -1], [256, 0], [0, 256], [1.5, 2], ['3', 4], [NaN, 0]]) {
    assert.strictEqual(Board.setPixel(b, x, y, 1), false, `cell ${x},${y}`);
  }
  for (const c of [-1, 16, 2.5, '3', null]) {
    assert.strictEqual(Board.setPixel(b, 0, 0, c), false, `colour ${c}`);
  }
  assert.ok(b.cells.every((c) => c === 0), 'nothing was written');
});

test('screenToCell maps a scaled-up board back to cells', () => {
  // Board shown at 512x512 on screen, starting at (100, 50): each cell is 2px.
  const rect = { left: 100, top: 50, width: 512, height: 512 };
  assert.deepStrictEqual(Board.screenToCell(rect, 100, 50, 256), { x: 0, y: 0 });
  assert.deepStrictEqual(Board.screenToCell(rect, 101.9, 51.9, 256), { x: 0, y: 0 });
  assert.deepStrictEqual(Board.screenToCell(rect, 102, 52, 256), { x: 1, y: 1 });
  assert.deepStrictEqual(Board.screenToCell(rect, 611.9, 561.9, 256), { x: 255, y: 255 });
  assert.strictEqual(Board.screenToCell(rect, 99, 60, 256), null);
  assert.strictEqual(Board.screenToCell(rect, 612, 60, 256), null);
});

test('pack4/unpack4: two squares per byte, round trip, odd counts too', () => {
  const cells = Uint8Array.from({ length: 33 }, (_, i) => i % 16);
  const packed = Board.pack4(cells);
  assert.strictEqual(packed.length, 17);
  assert.strictEqual(packed[0], 0x01);
  assert.strictEqual(packed[7], 0xef);
  assert.deepStrictEqual(Board.unpack4(packed, 33), cells);
});
