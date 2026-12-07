// Load measurements for development: GET /api/stats, only when the server is
// started with PLACEBOARD_STATS=1. Each read reports what happened since the
// previous read (CPU, event-loop delay, placements per second).
const { monitorEventLoopDelay, performance, PerformanceObserver } = require('node:perf_hooks');

function createStats() {
  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();
  let placements = 0;
  let gc = { count: 0, totalMs: 0, maxMs: 0 };
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      gc.count++;
      gc.totalMs += e.duration;
      gc.maxMs = Math.max(gc.maxMs, e.duration);
    }
  }).observe({ type: 'gc' });
  let last = { at: performance.now(), cpu: process.cpuUsage(), placements: 0 };

  return {
    countPlacement() {
      placements++;
    },
    read(clients) {
      const now = performance.now();
      const cpu = process.cpuUsage(last.cpu);
      const seconds = (now - last.at) / 1000;
      const ms = (ns) => Math.round(ns / 1e5) / 10;
      const out = {
        seconds: Math.round(seconds * 10) / 10,
        clients,
        placements,
        placementsPerSecond: Math.round((placements - last.placements) / seconds),
        cpuPercent: Math.round(((cpu.user + cpu.system) / 1000 / (now - last.at)) * 100),
        loopDelayP50Ms: ms(loop.percentile(50)),
        loopDelayP99Ms: ms(loop.percentile(99)),
        loopDelayMaxMs: ms(loop.max),
        rssMB: Math.round(process.memoryUsage().rss / 1048576),
        gcCount: gc.count,
        gcTotalMs: Math.round(gc.totalMs),
        gcMaxMs: Math.round(gc.maxMs),
      };
      gc = { count: 0, totalMs: 0, maxMs: 0 };
      loop.reset();
      last = { at: now, cpu: process.cpuUsage(), placements };
      return out;
    },
  };
}

module.exports = { createStats };
