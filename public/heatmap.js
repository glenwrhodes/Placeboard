// The heatmap debug view: how many times each square has been painted,
// counted from the timelapse history, and the colours to show it in.
// Shared by the page and the tests.
//
// The scale is logarithmic: on a busy board a few squares are painted
// hundreds of times, and a straight scale would leave everything else the
// same dark colour. Painted once is the bottom of the ramp, the busiest square
// the top; never painted is near-black, apart from both.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Heatmap = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const UNPAINTED = '#0a0b0f';
  // Deep purple, through red and orange, to pale yellow (like "inferno").
  const RAMP = [
    [0, '#2d0f5e'],
    [0.25, '#6f1d7b'],
    [0.5, '#b8325a'],
    [0.75, '#f1711f'],
    [0.9, '#fbbe23'],
    [1, '#fcffa4'],
  ];

  const hexRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const RAMP_RGB = RAMP.map(([t, hex]) => [t, hexRgb(hex)]);

  // Paints per square, row by row, from a decoded history.
  function countPaints(history, size) {
    const counts = new Uint32Array(size * size);
    const cells = history.cells;
    for (let i = 0; i < cells.length; i++) {
      const v = cells[i];
      counts[((v >>> 12) & 4095) * size + (v & 4095)]++;
    }
    return counts;
  }

  // Where a count sits on the ramp, 0 to 1; -1 for never painted.
  function heatLevel(count, max) {
    if (count <= 0) return -1;
    return max > 1 ? Math.log(count) / Math.log(max) : 0;
  }

  // [r, g, b] at t (0 to 1) along the ramp.
  function rampColor(t) {
    for (let i = 1; i < RAMP_RGB.length; i++) {
      const [t1, c1] = RAMP_RGB[i];
      if (t <= t1) {
        const [t0, c0] = RAMP_RGB[i - 1];
        const f = (t - t0) / (t1 - t0);
        return c0.map((v, k) => Math.round(v + (c1[k] - v) * f));
      }
    }
    return RAMP_RGB.at(-1)[1];
  }

  // The colour of every count from 0 to max, as [r, g, b].
  function heatColors(max) {
    const out = [hexRgb(UNPAINTED)];
    for (let c = 1; c <= max; c++) out.push(rampColor(heatLevel(c, max)));
    return out;
  }

  // The most-painted square: { index, count } (the first one, on a tie).
  function hottest(counts) {
    let index = 0;
    for (let i = 1; i < counts.length; i++) if (counts[i] > counts[index]) index = i;
    return { index, count: counts[index] || 0 };
  }

  // The count halfway up the (log) scale, for the legend.
  const midCount = (max) => Math.max(1, Math.round(Math.sqrt(max)));

  return { UNPAINTED, RAMP, countPaints, heatLevel, rampColor, heatColors, hottest, midCount };
});
