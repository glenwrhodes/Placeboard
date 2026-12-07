// Fake visitors for demos and load: each bot connects over the same WebSocket
// a browser uses and draws a wandering line in its own colour.
//
//   npm run bots 20                     20 bots on http://localhost:3000
//   npm run bots -- 20 --rate 5         5 pixels a second per bot (default 3)
//   npm run bots -- 20 --seconds 30     stop after 30 seconds (default: Ctrl+C)
//   npm run bots -- 20 --seed 42        same lines every run
//   npm run bots -- 20 --url ws://host:port/ws
const WebSocket = require('ws');
const { createWalker, botColor } = require('../src/walker');

function parseArgs(argv) {
  const opts = {
    count: 10,
    rate: 3,
    seconds: 0,
    seed: Math.floor(Math.random() * 1e9),
    url: `ws://localhost:${process.env.PORT || 3000}/ws`,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--rate') opts.rate = Number(next());
    else if (a === '--seconds') opts.seconds = Number(next());
    else if (a === '--seed') opts.seed = Number(next());
    else if (a === '--url') opts.url = next();
    else if (/^\d+$/.test(a)) opts.count = Number(a);
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!(opts.count >= 1 && opts.count <= 500)) throw new Error('count must be 1 to 500');
  if (!(opts.rate > 0 && opts.rate <= 50)) throw new Error('--rate must be above 0 and at most 50');
  return opts;
}

function startBot(index, opts, stats) {
  let walker = null; // made once the server tells us the board size
  const color = botColor(index);
  const intervalMs = 1000 / opts.rate;
  let ws = null;
  let timer = null;
  let stopped = false;

  function tick() {
    if (walker && ws && ws.readyState === ws.OPEN) {
      const { x, y } = walker.step();
      ws.send(JSON.stringify({ type: 'place', x, y, color }));
      stats.sent++;
    }
    // A little jitter so 20 bots don't all fire on the same millisecond.
    timer = setTimeout(tick, intervalMs * (0.8 + Math.random() * 0.4));
  }

  function connect() {
    ws = new WebSocket(opts.url);
    let opened = false;
    ws.on('open', () => { opened = true; stats.connected++; });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return; // the board; bots don't need it
      const text = data.toString();
      // Everyone's pixels: bots don't need them, so skip decoding the bulk of traffic.
      if (text.startsWith('{"type":"pixel')) return;
      const msg = JSON.parse(text);
      if (msg.type === 'board' && !walker) walker = createWalker({ seed: opts.seed + index * 7919, size: msg.size });
      else if (msg.type === 'placed') stats.placed++;
      else if (msg.type === 'rejected') stats.rejected++;
    });
    ws.on('close', () => {
      if (opened) stats.connected--;
      if (!stopped) setTimeout(connect, 1000); // server restarted? try again
    });
    ws.on('error', () => {}); // 'close' follows and handles reconnecting
  }

  // Stagger start-up so bots join one after another, like a crowd arriving;
  // big crowds arrive faster so 200 bots are all in within about 5 seconds.
  setTimeout(() => { connect(); tick(); }, index * Math.min(150, 5000 / opts.count));

  return () => {
    stopped = true;
    clearTimeout(timer);
    if (ws) ws.close();
  };
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
  console.log(`${opts.count} bots -> ${opts.url}, ${opts.rate} px/s each, seed ${opts.seed}`);

  const stats = { connected: 0, sent: 0, placed: 0, rejected: 0 };
  const stops = [];
  for (let i = 0; i < opts.count; i++) stops.push(startBot(i, opts, stats));

  const report = () =>
    console.log(`connected ${stats.connected}/${opts.count}  placed ${stats.placed}  rejected ${stats.rejected}`);
  const reporter = setInterval(report, 5000);

  const stopAll = () => {
    clearInterval(reporter);
    stops.forEach((stop) => stop());
    report();
    setTimeout(() => process.exit(0), 200);
  };
  process.on('SIGINT', stopAll);
  process.on('SIGTERM', stopAll);
  if (opts.seconds > 0) setTimeout(stopAll, opts.seconds * 1000);
}

if (require.main === module) main();

module.exports = { parseArgs };
