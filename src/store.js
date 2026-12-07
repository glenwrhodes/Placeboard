// SQLite storage. Every placement is appended to one log table; the board,
// cooldowns (later) and the timelapse (later) are all derived from it.
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

function openStore(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  // With WAL, NORMAL is still safe if the server crashes; only a power cut or
  // OS crash can lose the last moments. It makes each insert ~10x cheaper
  // (no disk flush per placement), which matters with hundreds of visitors.
  db.pragma('synchronous = NORMAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS placements (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      x         INTEGER NOT NULL,
      y         INTEGER NOT NULL,
      color     INTEGER NOT NULL,
      user_id   TEXT    NOT NULL,
      placed_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS placements_user ON placements (user_id, placed_at);
  `);

  const insert = db.prepare(
    'INSERT INTO placements (x, y, color, user_id, placed_at) VALUES (?, ?, ?, ?, ?)'
  );
  const all = db.prepare('SELECT id, x, y, color FROM placements ORDER BY id');
  const count = db.prepare('SELECT COUNT(*) AS n FROM placements');

  return {
    // Returns the new placement's id.
    addPlacement({ x, y, color, userId, placedAt }) {
      return Number(insert.run(x, y, color, userId, placedAt).lastInsertRowid);
    },
    // Calls fn({ id, x, y, color }) for every placement, oldest first.
    eachPlacement(fn) {
      for (const row of all.iterate()) fn(row);
    },
    countPlacements() {
      return count.get().n;
    },
    close() {
      db.close();
    },
  };
}

module.exports = { openStore };
