// Dev helper: runs `npm start`, takes a headless screenshot, stops the server.
// Usage: node tools/shot.js [out.png] [width] [height]
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const out = process.argv[2] || 'shots/board.png';
const width = Number(process.argv[3]) || 1280;
const height = Number(process.argv[4]) || 800;
const PORT = 3123;

// Use an already-installed headless Chromium if Playwright's own one is missing.
function findChromium() {
  const root = path.join(process.env.LOCALAPPDATA || '', 'ms-playwright');
  if (!fs.existsSync(root)) return undefined;
  const dirs = fs.readdirSync(root).filter((d) => d.startsWith('chromium_headless_shell-')).sort().reverse();
  for (const d of dirs) {
    for (const sub of ['chrome-headless-shell-win64', 'chrome-win']) {
      for (const exe of ['chrome-headless-shell.exe', 'headless_shell.exe']) {
        const p = path.join(root, d, sub, exe);
        if (fs.existsSync(p)) return p;
      }
    }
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

(async () => {
  const server = spawn('npm', ['start'], {
    env: { ...process.env, PORT: String(PORT) },
    shell: true,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  server.stdout.on('data', (d) => process.stdout.write(`[server] ${d}`));
  let browser;
  try {
    await waitForServer(`http://localhost:${PORT}/`);
    browser = await chromium.launch({ headless: true, executablePath: findChromium() });
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.goto(`http://localhost:${PORT}/`);
    await page.waitForTimeout(300);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    await page.screenshot({ path: out });
    console.log(`saved ${out}`);
    if (errors.length) console.log('page errors:', errors);
  } finally {
    if (browser) await browser.close();
    // npm start spawns node as a child; kill the whole tree on Windows.
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(server.pid), '/T', '/F'], { windowsHide: true });
    else server.kill();
  }
})();
