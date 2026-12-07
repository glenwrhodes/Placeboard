// The board as it travels to a new visitor: 4 bits per square, then a fast
// deflate. A 1024x1024 board is 1 MB raw; this is 512 KB at most, and a
// lightly painted board shrinks to tens of KB. Costs a few ms per visitor.
const zlib = require('node:zlib');
const Board = require('../public/board');

function encodeSnapshot(cells) {
  return zlib.deflateRawSync(Board.pack4(cells), { level: 1 });
}

function decodeSnapshot(buf, size) {
  return Board.unpack4(zlib.inflateRawSync(buf), size * size);
}

module.exports = { encodeSnapshot, decodeSnapshot };
