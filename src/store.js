// SQLite storage. Every placement is appended to one log table; the board,
// the cooldowns and the timelapse are all derived from it.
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
  const newestFirst = db.prepare('SELECT user_id, placed_at FROM placements ORDER BY id DESC');
  const timeline = db.prepare('SELECT x, y, color, placed_at FROM placements ORDER BY id').raw();

  return {
    // Returns the new placement's id.
    addPlacement({ x, y, color, userId, placedAt }) {
      return Number(insert.run(x, y, color, userId, placedAt).lastInsertRowid);
    },
    // Calls fn({ id, x, y, color }) for every placement, oldest first.
    eachPlacement(fn) {
      for (const row of all.iterate()) fn(row);
    },
    // Each user's latest placement at or after `since` (ms), as
    // [[userId, placedAt], ...]. Reads backwards from the newest row and stops
    // at the first older one, so it only touches the last few seconds of log.
    // (Rows are written as they happen, so newer ids have newer times.)
    lastPlacementsSince(since) {
      const latest = new Map();
      for (const { user_id: userId, placed_at: placedAt } of newestFirst.iterate()) {
        if (placedAt < since) break;
        if (!latest.has(userId)) latest.set(userId, placedAt);
      }
      return [...latest];
    },
    // Calls fn(x, y, color, placedAt) for every placement, oldest first
    // (for the timelapse; rows come back as arrays, which is faster).
    eachTimedPlacement(fn) {
      for (const [x, y, color, placedAt] of timeline.iterate()) fn(x, y, color, placedAt);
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
