// The live board on the server: rebuilt from the placement log at start,
// then kept in memory. place() checks a request, saves it, then applies it.
//
// Cooldown: after placing, a user waits cooldownMs before the next pixel.
// Results carry waitMs (how long until the next pixel is allowed) rather than
// a clock time, so a page with a wrong clock still counts down correctly.
const Board = require('../public/board');
const { encodeSnapshot } = require('./snapshot');

// Expired cooldowns are swept out of memory every this many placements.
const SWEEP_EVERY = 1000;

function createGame({ store, size = Board.SIZE, cooldownMs = 0 }) {
  const board = Board.createBoard(size);
  store.eachPlacement(({ x, y, color }) => Board.setPixel(board, x, y, color));

  const readyAt = new Map(); // userId -> time the next pixel is allowed
  let sinceSweep = 0;

  function sweep(now) {
    for (const [userId, t] of readyAt) if (t <= now) readyAt.delete(userId);
  }

  // How long this user must still wait before their next pixel; 0 if ready.
  function waitMs(userId, now = Date.now()) {
    return Math.max(0, (readyAt.get(userId) || 0) - now);
  }

  function place(userId, x, y, color, now = Date.now()) {
    if (!Board.isValidCell(board, x, y)) return { ok: false, reason: 'bad-cell' };
    if (!Board.isValidColor(color)) return { ok: false, reason: 'bad-color' };
    const ready = readyAt.get(userId);
    if (ready > now) return { ok: false, reason: 'cooldown', waitMs: ready - now };
    // Save first: the board only changes once the placement is stored.
    const id = store.addPlacement({ x, y, color, userId, placedAt: now });
    Board.setPixel(board, x, y, color);
    if (cooldownMs > 0) readyAt.set(userId, now + cooldownMs);
    if (++sinceSweep >= SWEEP_EVERY) {
      sinceSweep = 0;
      sweep(now);
    }
    return { ok: true, placement: { id, x, y, color }, waitMs: cooldownMs };
  }

  // The whole board as one byte per cell, row by row.
  function snapshot() {
    return Buffer.from(board.cells);
  }

  // The whole board, packed and compressed for sending (see snapshot.js).
  function encodedSnapshot() {
    return encodeSnapshot(board.cells);
  }

  return { board, cooldownMs, place, waitMs, snapshot, encodedSnapshot };
}

module.exports = { createGame };
