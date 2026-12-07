// Fake visitors for demos and load: each bot connects over the same WebSocket
// a browser uses and draws a wandering line in its own colour.
//
//   npm run bots 20                     20 bots on http://localhost:3000
//   npm run bots -- 20 --rate 5         at most 5 pixels a second per bot (default 3);
//                                       the server's cooldown usually sets the pace
//   npm run bots -- 20 --seconds 30     stop after 30 seconds (default: Ctrl+C)
//   npm run bots -- 20 --seed 42        same lines every run
//   npm run bots -- 20 --url ws://host:port/ws
const crypto = require('node:crypto');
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

// One bot: a visitor of its own (its own pb_id cookie, kept across
// reconnects) that obeys the cooldown like a page does. It sends one pixel,
// waits for the server's answer, then sleeps for the longer of the server's
// waitMs and its own --rate interval. A pixel that's rejected anyway is tried
// again, so the line has no gaps.
function startBot(index, opts, stats) {
  let walker = null; // made once the server tells us the board size
  const color = botColor(index);
  const visitorId = crypto.randomUUID();
  const intervalMs = 1000 / opts.rate;
  let ws = null;
  let timer = null;
  let stopped = false;
  let cell = null; // the next square to paint, kept until it's placed

  function schedule(waitMs) {
    clearTimeout(timer);
    // A little jitter on the rate so 20 bots don't all fire on the same
    // millisecond; the server's wait is never shortened.
    timer = setTimeout(send, Math.max(waitMs, intervalMs * (0.8 + Math.random() * 0.4)));
  }

  function send() {
    if (stopped || !walker || !ws || ws.readyState !== ws.OPEN) return;
    if (!cell) cell = walker.step();
    ws.send(JSON.stringify({ type: 'place', x: cell.x, y: cell.y, color }));
    stats.sent++;
  }

  function connect() {
    ws = new WebSocket(opts.url, { headers: { Cookie: `pb_id=${visitorId}` } });
    let opened = false;
    ws.on('open', () => { opened = true; stats.connected++; });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return; // the board; bots don't need it
      const text = data.toString();
      // Everyone's pixels: bots don't need them, so skip decoding the bulk of traffic.
      if (text.startsWith('{"type":"pixel')) return;
      const msg = JSON.parse(text);
      if (msg.type === 'board' && !walker) {
        walker = createWalker({ seed: opts.seed + index * 7919, size: msg.size });
      } else if (msg.type === 'cooldown') {
        // Sent on connect, after a restart too: the server says when we may go.
        clearTimeout(timer);
        timer = setTimeout(send, msg.waitMs);
      } else if (msg.type === 'placed') {
        stats.placed++;
        cell = null;
        schedule(msg.waitMs);
      } else if (msg.type === 'rejected') {
        stats.rejected++;
        if (msg.reason !== 'cooldown') cell = null; // a bad square: move on
        schedule(msg.waitMs || 0);
      }
    });
    ws.on('close', () => {
      clearTimeout(timer);
      if (opened) stats.connected--;
      if (!stopped) setTimeout(connect, 1000); // server restarted? try again
    });
    ws.on('error', () => {}); // 'close' follows and handles reconnecting
  }

  // Stagger start-up so bots join one after another, like a crowd arriving;
  // big crowds arrive faster so 200 bots are all in within about 5 seconds.
  timer = setTimeout(connect, index * Math.min(150, 5000 / opts.count));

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

  // Pixels a second since the last report: with a cooldown, about count / cooldown.
  let lastPlaced = 0;
  let lastAt = Date.now();
  const report = () => {
    const now = Date.now();
    const perSec = ((stats.placed - lastPlaced) * 1000) / Math.max(1, now - lastAt);
    lastPlaced = stats.placed;
    lastAt = now;
    console.log(`connected ${stats.connected}/${opts.count}  placed ${stats.placed} (${perSec.toFixed(1)}/s)  rejected ${stats.rejected}`);
  };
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

module.exports = { parseArgs, startBot };
