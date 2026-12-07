// Board logic shared by the browser (global `Board`) and Node (require).
// No DOM or I/O here, so it can be unit tested and reused by the server.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Board = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const SIZE = 1024; // default; the server's BOARD_SIZE setting decides

  // 16 colours. Index 0 is the blank board colour.
  const PALETTE = [
    '#ffffff', '#c2c3c7', '#5f574f', '#1d1b24',
    '#e83b3b', '#f7962f', '#fbe14b', '#8fd14f',
    '#2e9e4a', '#1fb5a8', '#4fb6f0', '#2f5fd8',
    '#7b3fd6', '#f06bb0', '#8a5a3c', '#f4c7a1',
  ];

  function createBoard(size = SIZE) {
    return { size, cells: new Uint8Array(size * size) };
  }

  function isValidCell(board, x, y) {
    return Number.isInteger(x) && Number.isInteger(y) &&
      x >= 0 && y >= 0 && x < board.size && y < board.size;
  }

  function isValidColor(color) {
    return Number.isInteger(color) && color >= 0 && color < PALETTE.length;
  }

  function getPixel(board, x, y) {
    if (!isValidCell(board, x, y)) return undefined;
    return board.cells[y * board.size + x];
  }

  // Returns true if the pixel was set, false if the input was invalid.
  function setPixel(board, x, y, color) {
    if (!isValidCell(board, x, y) || !isValidColor(color)) return false;
    board.cells[y * board.size + x] = color;
    return true;
  }

  // Maps a point on screen to a board cell, given the board's on-screen rect.
  // Returns null when the point is outside the board.
  function screenToCell(rect, clientX, clientY, size = SIZE) {
    const x = Math.floor(((clientX - rect.left) / rect.width) * size);
    const y = Math.floor(((clientY - rect.top) / rect.height) * size);
    if (x < 0 || y < 0 || x >= size || y >= size) return null;
    return { x, y };
  }

  // 16 colours fit in 4 bits, so the board travels two squares per byte:
  // high nibble first. An odd count leaves the last low nibble 0.
  function pack4(cells) {
    const out = new Uint8Array(Math.ceil(cells.length / 2));
    for (let i = 0; i < cells.length; i += 2) {
      out[i >> 1] = (cells[i] << 4) | (i + 1 < cells.length ? cells[i + 1] : 0);
    }
    return out;
  }

  function unpack4(packed, count) {
    const cells = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
      const b = packed[i >> 1];
      cells[i] = i & 1 ? b & 15 : b >> 4;
    }
    return cells;
  }

  return { SIZE, PALETTE, createBoard, isValidCell, isValidColor, getPixel, setPixel, screenToCell, pack4, unpack4 };
});
