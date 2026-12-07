// Runs every browser check (tools/check-*.js) one after another, the same way
// on a desktop and in CI, and ends with a summary. Exits non-zero if any fail.
//
//   npm run check                    all of them
//   npm run check -- player heatmap  just these
//
// Each check starts its own server on port 3123, so they can't run in
// parallel. A check that hangs is stopped after CHECK_TIMEOUT_MS.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const CHECK_TIMEOUT_MS = 5 * 60 * 1000;

const all = fs.readdirSync(__dirname)
  .filter((f) => /^check-.+\.js$/.test(f) && f !== 'check-all.js')
  .map((f) => f.slice('check-'.length, -'.js'.length))
  .sort();
const wanted = process.argv.slice(2);
const unknown = wanted.filter((w) => !all.includes(w));
if (unknown.length) {
  console.error(`no such check: ${unknown.join(', ')} (have: ${all.join(', ')})`);
  process.exit(2);
}
const names = wanted.length ? wanted : all;

function run(name) {
  return new Promise((resolve) => {
    const started = Date.now();
    console.log(`\n=== ${name} ===`);
    const proc = spawn(process.execPath, [path.join(__dirname, `check-${name}.js`)], {
      cwd: path.join(__dirname, '..'),
      stdio: 'inherit',
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      console.log(`=== ${name}: still running after ${CHECK_TIMEOUT_MS / 60000} min, stopping it ===`);
      proc.kill();
    }, CHECK_TIMEOUT_MS);
    proc.on('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ name, ok: code === 0, how: signal ? `stopped (${signal})` : `exit ${code}`, s: (Date.now() - started) / 1000 });
    });
  });
}

(async () => {
  const results = [];
  for (const name of names) results.push(await run(name));
  console.log('\n=== summary ===');
  for (const r of results) {
    console.log(`${r.ok ? 'pass' : 'FAIL'}  ${r.name.padEnd(10)} ${r.s.toFixed(0).padStart(4)} s${r.ok ? '' : `  (${r.how})`}`);
  }
  const failed = results.filter((r) => !r.ok).length;
  const total = results.reduce((a, r) => a + r.s, 0);
  console.log(`${results.length - failed} of ${results.length} passed in ${Math.round(total)} s`);
  process.exitCode = failed ? 1 : 0;
})();
