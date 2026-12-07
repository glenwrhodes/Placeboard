// Dev helper: runs `npm start` on a spare port, opens a headless page,
// runs `fn(page, url)`, then closes the browser and stops the server.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const PORT = 3123;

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

async function waitForServer(url, tries = 50) {
  for (let i = 0; i < tries; i++) {
    try { if ((await fetch(url)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
}

async function withServerPage(fn, { width = 1280, height = 800 } = {}) {
  const server = spawn('npm', ['start'], {
    env: { ...process.env, PORT: String(PORT) },
    shell: true,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  server.stdout.on('data', (d) => process.stdout.write(`[server] ${d}`));
  let browser;
  const errors = [];
  try {
    const url = `http://localhost:${PORT}/`;
    await waitForServer(url);
    browser = await chromium.launch({ headless: true, executablePath: findChromium() });
    const page = await browser.newPage({ viewport: { width, height } });
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.goto(url);
    await fn(page, url);
  } finally {
    if (browser) await browser.close();
    // npm start spawns node as a child; kill the whole tree on Windows.
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(server.pid), '/T', '/F'], { windowsHide: true });
    else server.kill();
  }
  if (errors.length) {
    console.log('page errors:', errors);
    process.exitCode = 1;
  }
}

function ensureDir(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
}

module.exports = { withServerPage, ensureDir };
