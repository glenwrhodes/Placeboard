// Dev helper: runs the server on a spare port with a throwaway database,
// opens a headless page, runs `fn(page, ctx)`, then cleans everything up.
// ctx = { url, restartServer(), openPage(size?) } — restartServer stops and
// starts the real server process on the same database, like a production
// restart; openPage opens another visitor's page on the same server.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const PORT = 3123;
const ROOT = path.join(__dirname, '..');

// Speed limits in the checks (how fast a seek must be, and so on) are
// multiplied by this. Shared CI machines are slower and busier than a
// desktop; correctness checks stay exact everywhere.
const SLOW = process.env.CI ? 4 : 1;

// Runs one of the project's Node scripts (src/server.js, scripts/bots.js)
// directly: no shell or npm in between, so stopProcess() really stops it on
// Windows, macOS and Linux alike.
function runScript(script, args = [], opts = {}) {
  return spawn(process.execPath, [script, ...args], { cwd: ROOT, windowsHide: true, ...opts });
}

function stopProcess(proc) {
  if (proc && proc.exitCode === null && proc.signalCode === null) proc.kill();
}

// Use an already-installed headless Chromium if Playwright's own one is missing.
function findChromium() {
  const root = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  if (!fs.existsSync(root)) return undefined;
  const dirs = fs.readdirSync(root).filter((d) => d.startsWith('chromium_headless_shell-')).sort().reverse();
  for (const d of dirs) {
    const p = path.join(root, d, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
    if (fs.existsSync(p)) return p;
  }
  return undefined;
}

async function waitFor(check, what, tries = 50) {
  for (let i = 0; i < tries; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const serverUp = (url) => fetch(url).then((r) => r.ok, () => false);

function startServerProcess(dbPath, extraEnv = {}) {
  const proc = runScript('src/server.js', [], {
    // The checks paint many pixels quickly, so no cooldown unless one asks for it.
    env: { ...process.env, PORT: String(PORT), DB_PATH: dbPath, COOLDOWN_SECONDS: '0', ...extraEnv },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  proc.stdout.on('data', (d) => process.stdout.write(`[server] ${d}`));
  return proc;
}

const stopServerProcess = stopProcess;

// beforeStart(dbPath): runs before the server starts, e.g. to prefill history.
async function withServerPage(fn, { width = 1280, height = 800, env = {}, beforeStart } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'placeboard-check-'));
  const dbPath = path.join(tmp, 'check.db');
  const url = `http://localhost:${PORT}/`;
  if (beforeStart) await beforeStart(dbPath);
  let proc = startServerProcess(dbPath, env);
  let browser;
  const errors = [];
  let restarting = false; // reconnect attempts are refused while the server is down

  const restartServer = async () => {
    restarting = true;
    stopServerProcess(proc);
    await waitFor(async () => !(await serverUp(url)), 'server to stop');
    proc = startServerProcess(dbPath, env);
    await waitFor(() => serverUp(url), 'server to start', 300);
    restarting = false;
  };
  const expectedError = (text) => restarting && text.includes('ERR_CONNECTION_REFUSED');

  try {
    await waitFor(() => serverUp(url), 'server to start', 300); // a big history takes a few seconds
    browser = await chromium.launch({ headless: true, executablePath: findChromium() });
    // Each page gets its own browser context, so it acts like a separate visitor.
    const openPage = async (size = { width, height }) => {
      const p = await browser.newPage({ viewport: size });
      p.on('pageerror', (e) => errors.push(e.message));
      p.on('console', (m) => m.type() === 'error' && !expectedError(m.text()) && errors.push(m.text()));
      await p.goto(url);
      return p;
    };
    const page = await openPage();
    await fn(page, { url, restartServer, openPage });
  } finally {
    if (browser) await browser.close();
    stopServerProcess(proc);
    await waitFor(async () => !(await serverUp(url)), 'server to stop').catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  if (errors.length) {
    console.log('page errors:', errors);
    process.exitCode = 1;
  }
}

function ensureDir(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
}

module.exports = { withServerPage, ensureDir, runScript, stopProcess, SLOW };
