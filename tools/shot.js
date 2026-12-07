// Dev helper: screenshot of the page as it loads.
// Usage: node tools/shot.js [out.png] [width] [height]
const { withServerPage, ensureDir } = require('./browser');

const out = process.argv[2] || 'shots/board.png';
const width = Number(process.argv[3]) || 1280;
const height = Number(process.argv[4]) || 800;

withServerPage(async (page) => {
  await page.waitForTimeout(300);
  ensureDir(out);
  await page.screenshot({ path: out });
  console.log(`saved ${out}`);
}, { width, height });
