// The timelapse history, kept in memory so a request never has to read the
// whole placement log from SQLite (2 million rows took about 5 s, and the
// server could do nothing else meanwhile). Two typed arrays, 8 bytes a
// placement: 16 MB for 2 million. Filled at start-up and as pixels are placed.
//
// encode() gives the format in public/history.js, byte for byte.
const os = require('node:os');
const { packCell } = require('../public/history');

// The typed arrays are copied straight into the little-endian format.
if (os.endianness() !== 'LE') throw new Error('history-log.js assumes a little-endian machine');

const HEADER = 16;

function createHistoryLog({ size, capacity = 1 << 16 }) {
  let cells = new Uint32Array(capacity);
  let seconds = new Uint32Array(capacity);
  let count = 0;
  let startMs = 0; // time of the first placement

  function grow() {
    const bigger = (arr) => {
      const next = new Uint32Array(arr.length * 2);
      next.set(arr);
      return next;
    };
    cells = bigger(cells);
    seconds = bigger(seconds);
  }

  function append(x, y, color, placedAt) {
    if (count === 0) startMs = placedAt;
    if (count === cells.length) grow();
    cells[count] = packCell(x, y, color);
    // A clock that went backwards would make this negative: clamp to 0.
    seconds[count] = Math.max(0, Math.floor((placedAt - startMs) / 1000));
    count++;
  }

  // Everything so far as one buffer (a ~10 ms copy for 2 million). Later
  // appends don't change it, so it can be compressed off the main thread.
  function encode() {
    const out = new Uint8Array(HEADER + count * 8);
    const view = new DataView(out.buffer);
    view.setUint32(0, count, true);
    view.setUint32(4, size, true);
    view.setFloat64(8, startMs, true);
    out.set(new Uint8Array(cells.buffer, 0, count * 4), HEADER);
    out.set(new Uint8Array(seconds.buffer, 0, count * 4), HEADER + count * 4);
    return out;
  }

  return {
    append,
    encode,
    get count() { return count; },
  };
}

module.exports = { createHistoryLog };
