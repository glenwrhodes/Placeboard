// The live board on the server: rebuilt from the placement log at start,
// then kept in memory. place() checks a request, saves it, then applies it.
const Board = require('../public/board');
const { encodeSnapshot } = require('./snapshot');

function createGame({ store, size = Board.SIZE }) {
  const board = Board.createBoard(size);
  store.eachPlacement(({ x, y, color }) => Board.setPixel(board, x, y, color));

  function place(userId, x, y, color, now = Date.now()) {
    if (!Board.isValidCell(board, x, y)) return { ok: false, reason: 'bad-cell' };
    if (!Board.isValidColor(color)) return { ok: false, reason: 'bad-color' };
    // Save first: the board only changes once the placement is stored.
    const id = store.addPlacement({ x, y, color, userId, placedAt: now });
    Board.setPixel(board, x, y, color);
    return { ok: true, placement: { id, x, y, color } };
  }

  // The whole board as one byte per cell, row by row.
  function snapshot() {
    return Buffer.from(board.cells);
  }

  // The whole board, packed and compressed for sending (see snapshot.js).
  function encodedSnapshot() {
    return encodeSnapshot(board.cells);
  }

  return { board, place, snapshot, encodedSnapshot };
}

module.exports = { createGame };
