// The timelapse history: every placement, oldest first, as one binary blob.
// Shared by the server (encode), the page and the tests (decode).
//
//   bytes 0-3     count      number of placements (uint32)
//   bytes 4-7     size       board width and height (uint32)
//   bytes 8-15    startMs    time of the first placement, ms since 1970 (float64)
//   then count x uint32      x | y << 12 | color << 24   (x, y up to 4095)
//   then count x uint32      seconds since startMs
//
// Little-endian throughout. Columns rather than rows: all the squares, then
// all the times, which compresses better. The server sends it gzipped.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.History = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const HEADER = 16;

  const packCell = (x, y, color) => (x | (y << 12) | (color << 24)) >>> 0;
  const cellX = (v) => v & 4095;
  const cellY = (v) => (v >>> 12) & 4095;
  const cellColor = (v) => v >>> 24;

  // placements: arrays of x, y, color and placedAt (ms), all the same length.
  function encodeHistory({ size, xs, ys, colors, times }) {
    const count = xs.length;
    const buf = new ArrayBuffer(HEADER + count * 8);
    const view = new DataView(buf);
    const startMs = count ? times[0] : 0;
    view.setUint32(0, count, true);
    view.setUint32(4, size, true);
    view.setFloat64(8, startMs, true);
    for (let i = 0; i < count; i++) {
      view.setUint32(HEADER + i * 4, packCell(xs[i], ys[i], colors[i]), true);
      // A clock that went backwards would make this negative: clamp to 0.
      view.setUint32(HEADER + count * 4 + i * 4, Math.max(0, Math.floor((times[i] - startMs) / 1000)), true);
    }
    return new Uint8Array(buf);
  }

  // buf: an ArrayBuffer holding exactly the (already unzipped) history.
  function decodeHistory(buf) {
    const view = new DataView(buf);
    const count = view.getUint32(0, true);
    const size = view.getUint32(4, true);
    const startMs = view.getFloat64(8, true);
    if (buf.byteLength !== HEADER + count * 8) throw new Error('history is the wrong length');
    const cells = new Uint32Array(count);
    const seconds = new Uint32Array(count);
    for (let i = 0; i < count; i++) {
      cells[i] = view.getUint32(HEADER + i * 4, true);
      seconds[i] = view.getUint32(HEADER + count * 4 + i * 4, true);
    }
    return { count, size, startMs, cells, seconds };
  }

  return { encodeHistory, decodeHistory, packCell, cellX, cellY, cellColor };
});
