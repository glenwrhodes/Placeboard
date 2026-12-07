// Measures Placeboard under load: server start-up with a long history, the
// first board download, server load with N bots, page load and draw time,
// and how smooth panning and zooming stay while the bots draw.
//
//   node tools/measure.js --label before --bots 200 --size 1024 --prefill 2000000 --seconds 20
//
// Writes shots/measure-<label>.json and prints a summary.
const assert = require('node:assert');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const WebSocket = require('ws');
const { chromium } = require('playwright');
const { createWalker, botColor } = require('../src/walker');
const { openStore } = require('../src/store');

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1]]);
  return acc;
}, []));
const LABEL = args.label || 'run';
const BOTS = Number(args.bots || 200);
const SIZE = Number(args.size || 1024);
const PREFILL = Number(args.prefill || 0);
const SECONDS = Number(args.seconds || 20);
const PORT = 3124;
const ROOT = path.join(__dirname, '..');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (arr, p) => { const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

function findChromium() {
  const root = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  const dirs = fs.existsSync(root) ? fs.readdirSync(root).filter((d) => d.startsWith('chromium_headless_shell-')).sort().reverse() : [];
  for (const d of dirs) {
    const p = path.join(root, d, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

// Fills the database with `n` placements drawn by wandering bots, like a long session.
function prefill(dbPath, n) {
  openStore(dbPath).close(); // creates the schema
  const db = new Database(dbPath);
  const insert = db.prepare('INSERT INTO placements (x, y, color, user_id, placed_at) VALUES (?, ?, ?, ?, ?)');
  const walkers = Array.from({ length: 200 }, (_, i) => createWalker({ seed: 1000 + i, size: SIZE }));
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

const killTree = (p) => p && p.exitCode === null && spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true });

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'placeboard-measure-'));
  const dbPath = path.join(tmp, 'm.db');
  const base = `http://localhost:${PORT}`;
  const result = { label: LABEL, bots: BOTS, size: SIZE, prefill: PREFILL };
  let server, bots, browser;

  try {
    if (PREFILL) {
      const t = Date.now();
      prefill(dbPath, PREFILL);
      console.log(`prefilled ${PREFILL} placements in ${Date.now() - t} ms`);
    }

    // ---- server start-up (rebuilds the board from the whole history) ----
    const t0 = Date.now();
    server = spawn(process.execPath, ['src/server.js'], {
      cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'],
      // No cooldown: this measures load, so the bots' --rate sets the pace.
      env: { ...process.env, PORT: String(PORT), DB_PATH: dbPath, BOARD_SIZE: String(SIZE), PLACEBOARD_STATS: '1', COOLDOWN_SECONDS: '0' },
    });
    for (;;) {
      try { if ((await fetch(`${base}/api/stats`)).ok) break; } catch {}
      if (Date.now() - t0 > 60000) throw new Error('server did not start');
      await sleep(20);
    }
    result.serverStartMs = Date.now() - t0;
    console.log(`server up in ${result.serverStartMs} ms`);
    result.serverRssAtStartMB = (await (await fetch(`${base}/api/stats`)).json()).rssMB;

    // ---- one visitor's board download ----
    const tb = Date.now();
    const { bytes, ms } = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://localhost:${PORT}/ws`);
      ws.on('message', (d, isBinary) => {
        if (!isBinary) return;
        resolve({ bytes: ws._socket.bytesRead, ms: Date.now() - tb });
        ws.close();
      });
      ws.on('error', reject);
    });
    result.boardDownload = { ms, wireKB: round(bytes / 1024) };
    console.log('board download', result.boardDownload);

    // ---- the crowd ----
    bots = spawn(process.execPath, ['scripts/bots.js', String(BOTS), '--seed', '5', '--url', `ws://localhost:${PORT}/ws`], {
      cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    bots.stderr.on('data', (d) => process.stdout.write(`[bots] ${d}`));
    const tc = Date.now();
    for (;;) {
      const s = await (await fetch(`${base}/api/stats`)).json();
      console.log(`  ${s.clients} connected, loop p99 ${s.loopDelayP99Ms} ms, cpu ${s.cpuPercent}%`);
      if (s.clients >= BOTS) break;
      if (Date.now() - tc > 30000) throw new Error(`only ${s.clients} bots connected`);
      await sleep(1000);
    }
    result.botsConnectedMs = Date.now() - tc;
    console.log(`${BOTS} bots connected in ${result.botsConnectedMs} ms`);
    await sleep(3000); // settle
    await fetch(`${base}/api/stats`); // reset the counters

    if (args['server-only']) {
      // Just the server's load over time, one line per sample.
      const samples = [];
      for (let i = 0; i < SECONDS / 2; i++) {
        await sleep(2000);
        const s = await (await fetch(`${base}/api/stats`)).json();
        samples.push(s);
        console.log(`  ${s.placementsPerSecond}/s  cpu ${s.cpuPercent}%  loop p99 ${s.loopDelayP99Ms}  max ${s.loopDelayMaxMs} ms  gc ${s.gcCount}x total ${s.gcTotalMs} max ${s.gcMaxMs} ms`);
      }
      result.serverSamples = samples;
      return;
    }

    // ---- the page, under load ----
    browser = await chromium.launch({ headless: true, executablePath: findChromium() });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const tp = Date.now();
    await page.goto(base + '/');
    await page.waitForSelector('#board[data-ready="true"]', { timeout: 30000 });
    result.pageLoad = await page.evaluate(() => {
      const recv = performance.getEntriesByName('pb:board-received')[0];
      const draw = performance.getEntriesByName('pb:draw-all')[0];
      return { boardReceivedMs: Math.round(recv.startTime), drawAllMs: Math.round(draw.duration), readyMs: Math.round(performance.now()) };
    });
    result.pageLoad.wallMs = Date.now() - tp;
    console.log('page load', result.pageLoad);

    // Frame recorder: rAF intervals + long tasks, between start() and stop().
    await page.evaluate(() => {
      window.__rec = { frames: [], long: [], on: false };
      let last = performance.now();
      const loop = (t) => { if (window.__rec.on) window.__rec.frames.push(t - last); last = t; requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
      new PerformanceObserver((l) => { if (window.__rec.on) for (const e of l.getEntries()) window.__rec.long.push(e.duration); })
        .observe({ type: 'longtask', buffered: false });
    });
    const record = async (fn) => {
      await page.evaluate(() => { window.__rec.frames = []; window.__rec.long = []; window.__rec.on = true; });
      await fn();
      const r = await page.evaluate(() => { window.__rec.on = false; return window.__rec; });
      const f = r.frames.slice(1);
      return {
        frames: f.length,
        avgFrameMs: round(f.reduce((a, b) => a + b, 0) / f.length),
        p95FrameMs: round(pct(f, 95)),
        maxFrameMs: round(Math.max(...f)),
        framesOver50ms: f.filter((x) => x > 50).length,
        longTasks: r.long.length,
        longTaskTotalMs: Math.round(r.long.reduce((a, b) => a + b, 0)),
      };
    };

    const stage = await page.locator('#stage').boundingBox();
    const mid = { x: stage.x + stage.width / 2, y: stage.y + stage.height / 2 };
    await page.mouse.move(mid.x, mid.y);

    // Watching the whole board while the bots draw.
    result.watchWhole = await record(() => sleep(3000));
    await page.mouse.move(mid.x, stage.y + stage.height - 5);
    await page.screenshot({ path: path.join(ROOT, 'shots', `giant-whole-${LABEL}.png`) });
    await page.mouse.move(mid.x, mid.y);
    console.log('watch whole', result.watchWhole);

    // Zoom in and out, then pan around, with the bots still drawing.
    result.zoomAndPan = await record(async () => {
      for (let i = 0; i < 25; i++) { await page.mouse.wheel(0, -120); await sleep(16); }
      for (let r = 0; r < 3; r++) {
        await page.mouse.down();
        for (let i = 0; i < 40; i++) await page.mouse.move(mid.x + Math.cos(i / 6) * 200, mid.y + Math.sin(i / 6) * 120);
        await page.mouse.up();
      }
      for (let i = 0; i < 25; i++) { await page.mouse.wheel(0, 120); await sleep(16); }
    });

    // Watching zoomed in, as in the video.
    for (let i = 0; i < 15; i++) { await page.mouse.wheel(0, -120); await sleep(10); }
    result.watchZoomed = await record(() => sleep(3000));
    await page.screenshot({ path: path.join(ROOT, 'shots', `giant-zoomed-${LABEL}.png`) });
    console.log('zoom and pan', result.zoomAndPan, 'watch zoomed', result.watchZoomed);

    // One click: time until its pixel is on screen.
    await page.locator('#palette .swatch').nth(13).click();
    const r = await page.locator('#board').boundingBox();
    const s = r.width / SIZE;
    const cell = { x: Math.floor((mid.x - r.x) / s), y: Math.floor((mid.y - r.y) / s) };
    const tclick = Date.now();
    await page.mouse.click(mid.x, mid.y);
    await page.waitForFunction(([x, y, n]) => board.cells[y * n + x] === 13, [cell.x, cell.y, SIZE], { timeout: 5000, polling: 'raf' });
    result.clickToPixelMs = Date.now() - tclick;

    // ---- server load over the run ----
    const samples = [];
    for (let i = 0; i < SECONDS / 2; i++) {
      await sleep(2000);
      samples.push(await (await fetch(`${base}/api/stats`)).json());
    }
    const avg = (k) => round(samples.reduce((a, x) => a + x[k], 0) / samples.length);
    result.server = {
      clients: samples.at(-1).clients,
      placementsPerSecond: avg('placementsPerSecond'),
      cpuPercent: avg('cpuPercent'),
      loopDelayP99Ms: Math.max(...samples.map((x) => x.loopDelayP99Ms)),
      loopDelayMaxMs: Math.max(...samples.map((x) => x.loopDelayMaxMs)),
      rssMB: samples.at(-1).rssMB,
    };
    result.pageErrors = errors;
    assert.deepStrictEqual(errors, [], 'no page errors');
  } finally {
    if (browser) await browser.close();
    killTree(bots);
    killTree(server);
    await sleep(300);
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  fs.mkdirSync(path.join(ROOT, 'shots'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'shots', `measure-${LABEL}.json`), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
})().catch((e) => { console.error(e); process.exitCode = 1; });
