// Fills a database with `n` placements drawn by 200 wandering bots, like a
// long busy session, ending now. For measurements and browser checks.
const Database = require('better-sqlite3');
const { openStore } = require('../src/store');
const { createWalker, botColor } = require('../src/walker');

function prefill(dbPath, n, size = 1024) {
  openStore(dbPath).close(); // creates the schema
  const db = new Database(dbPath);
  const insert = db.prepare('INSERT INTO placements (x, y, color, user_id, placed_at) VALUES (?, ?, ?, ?, ?)');
  const walkers = Array.from({ length: 200 }, (_, i) => createWalker({ seed: 1000 + i, size }));
  const t0 = Date.now() - n * 2;
  db.transaction(() => {
    for (let i = 0; i < n; i++) {
      const b = i % walkers.length;
      const { x, y } = walkers[b].step();
      insert.run(x, y, botColor(b), `bot-${b}`, t0 + i * 2);
    }
  })();
  db.close();
}

module.exports = { prefill };
