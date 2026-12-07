const { test } = require('node:test');
const assert = require('node:assert');
const { openStore } = require('../src/store');
const { tempDbPath } = require('./helpers');

test('placements are stored and read back oldest first', () => {
  const store = openStore(':memory:');
  const a = store.addPlacement({ x: 1, y: 2, color: 3, userId: 'u1', placedAt: 1000 });
  const b = store.addPlacement({ x: 4, y: 5, color: 6, userId: 'u2', placedAt: 2000 });
  assert.ok(b > a);
  const rows = [];
  store.eachPlacement((r) => rows.push(r));
  assert.deepStrictEqual(rows, [
    { id: a, x: 1, y: 2, color: 3 },
    { id: b, x: 4, y: 5, color: 6 },
  ]);
  assert.strictEqual(store.countPlacements(), 2);
  store.close();
});

test('placements survive closing and reopening the database file', (t) => {
  const { dbPath, cleanup } = tempDbPath();
  t.after(cleanup);
  const s1 = openStore(dbPath);
  s1.addPlacement({ x: 7, y: 8, color: 9, userId: 'u', placedAt: 1 });
  s1.close();
  const s2 = openStore(dbPath);
  assert.strictEqual(s2.countPlacements(), 1);
  s2.close();
});
