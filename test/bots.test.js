const { test } = require('node:test');
const assert = require('node:assert');
const { startServer } = require('../src/server');
const { startBot } = require('../scripts/bots');
const { tempDbPath } = require('./helpers');

// Runs `count` bots against a fresh server for `ms`, returns their totals.
async function runBots(t, { count, ms, cooldownSeconds, rate = 50 }) {
  const { dbPath, cleanup } = tempDbPath();
  const s = await startServer({ port: 0, dbPath, size: 64, cooldownSeconds });
  t.after(async () => { await s.close(); cleanup(); });
  const opts = { count, rate, seed: 1, url: `ws://localhost:${s.server.address().port}/ws` };
  const stats = { connected: 0, sent: 0, placed: 0, rejected: 0 };
  const stops = Array.from({ length: count }, (_, i) => startBot(i, opts, stats));
  await new Promise((r) => setTimeout(r, ms));
  stops.forEach((stop) => stop());
  return stats;
}

test('bots wait out the cooldown: none rejected, one pixel per bot per cooldown', async (t) => {
  // 4 bots that would go 50 a second, held to one pixel per 0.3 s: in 1.4 s
  // each places at 0, 0.3, 0.6, 0.9 and 1.2 s (start-up is staggered a little).
  const stats = await runBots(t, { count: 4, ms: 1400, cooldownSeconds: 0.3 });
  assert.strictEqual(stats.rejected, 0);
  assert.ok(stats.placed >= 4 * 4 && stats.placed <= 4 * 5, `placed ${stats.placed}`);
});

test('with no cooldown, --rate sets the pace', async (t) => {
  const stats = await runBots(t, { count: 2, ms: 1000, cooldownSeconds: 0, rate: 10 });
  assert.strictEqual(stats.rejected, 0);
  assert.ok(stats.placed >= 12 && stats.placed <= 24, `placed ${stats.placed}`);
});
