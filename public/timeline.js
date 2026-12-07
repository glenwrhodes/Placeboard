// The timelapse's board at any point in the history, for the player: seek()
// moves to any placement index, forwards or backwards, quickly.
//
// Board snapshots are taken every `every` placements (at most MAX_SNAPSHOTS
// of them, 4 bits a square: 16 MB for a 1024 board), so going backwards, or
// far forwards, is: restore the nearest snapshot at or before the target,
// then replay at most `every` placements. Shared by the page and the tests.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Timeline = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const MAX_SNAPSHOTS = 32;
  const MIN_EVERY = 20000; // small histories: snapshots this far apart at least

  function pack4(cells) {
    const out = new Uint8Array(Math.ceil(cells.length / 2));
    for (let i = 0, j = 0; i < cells.length; i += 2, j++) out[j] = (cells[i] << 4) | (cells[i + 1] || 0);
    return out;
  }

  function unpack4Into(packed, cells) {
    for (let i = 0, j = 0; i < cells.length; i += 2, j++) {
      const b = packed[j];
      cells[i] = b >> 4;
      if (i + 1 < cells.length) cells[i + 1] = b & 15;
    }
  }

  // history: from History.decodeHistory (count, size, startMs, cells, seconds).
  function createTimeline(history, { every } = {}) {
    const { count, size } = history;
    const step = every || Math.max(MIN_EVERY, Math.ceil(count / MAX_SNAPSHOTS));
    const cells = new Uint8Array(size * size); // the board at `index`
    let index = 0; // placements applied so far: 0 is blank, count is the end

    const apply = (i) => {
      const v = history.cells[i];
      cells[((v >>> 12) & 4095) * size + (v & 4095)] = v >>> 24;
    };

    // One pass over the whole history, keeping a snapshot every `step`.
    const snapshots = [];
    for (let i = 0; i < count; i++) {
      if (i % step === 0) snapshots.push(pack4(cells));
      apply(i);
    }
    if (count === 0) snapshots.push(pack4(cells));
    cells.fill(0); // back to the start

    // Moves to `target` (clamped). Returns what changed: { from, to, full }.
    // full means many squares changed and the whole board should be redrawn;
    // otherwise placements from..to-1 are the only changes, in order.
    function seek(target) {
      target = Math.max(0, Math.min(count, Math.round(target)));
      const from = index;
      if (target >= index && target - index <= step) {
        for (let i = index; i < target; i++) apply(i);
        index = target;
        return { from, to: target, full: false };
      }
      const s = Math.min(Math.floor(target / step), snapshots.length - 1);
      unpack4Into(snapshots[s], cells);
      for (let i = s * step; i < target; i++) apply(i);
      index = target;
      return { from, to: target, full: true };
    }

    // When the placement shown last happened, ms since 1970 (the start time
    // before anything is placed).
    function timeAt(i = index) {
      return count === 0 ? 0 : history.startMs + history.seconds[Math.max(0, i - 1)] * 1000;
    }

    return {
      cells,
      seek,
      timeAt,
      count,
      size,
      snapshotEvery: step,
      snapshotCount: snapshots.length,
      get index() { return index; },
    };
  }

  return { createTimeline, MAX_SNAPSHOTS };
});
