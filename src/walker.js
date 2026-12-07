// A wandering line for bots: one cell per step, heading drifts a little at a
// time and bounces off the edges, so each bot leaves a recognisable trail.
// No I/O and seeded randomness, so it is deterministic and testable.

// 8 headings, clockwise from east. Each step moves to a neighbouring cell.
const DIRS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

// Small fast seeded PRNG (mulberry32). Returns floats in [0, 1).
function makeRandom(seed) {
  let a = seed >>> 0;
  return function random() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Colours bots draw with: everything except white (0) and light grey (1),
// which barely show on a blank board.
const BOT_COLORS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

function botColor(index) {
  return BOT_COLORS[index % BOT_COLORS.length];
}

function createWalker({ seed, size = 256, margin = 8 }) {
  const random = makeRandom(seed);
  let x = margin + Math.floor(random() * (size - 2 * margin));
  let y = margin + Math.floor(random() * (size - 2 * margin));
  let dir = Math.floor(random() * 8);

  // Turns gently most of the time, sharply now and then.
  function turn() {
    const r = random();
    if (r < 0.04) dir += random() < 0.5 ? 2 : -2;
    else if (r < 0.30) dir += random() < 0.5 ? 1 : -1;
    dir = (dir + 8) % 8;
  }

  // Flips the heading on whichever axis would leave the board.
  function bounce() {
    let [dx, dy] = DIRS[dir];
    if (x + dx < 0 || x + dx >= size) dx = -dx;
    if (y + dy < 0 || y + dy >= size) dy = -dy;
    dir = DIRS.findIndex(([a, b]) => a === dx && b === dy);
  }

  // The first call returns the start cell; each later call moves one cell.
  let started = false;
  function step() {
    if (started) {
      turn();
      bounce();
      x += DIRS[dir][0];
      y += DIRS[dir][1];
    }
    started = true;
    return { x, y };
  }

  return { step };
}

module.exports = { createWalker, makeRandom, botColor, BOT_COLORS };
