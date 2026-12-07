const { SIZE, PALETTE, createBoard, setPixel, screenToCell } = window.Board;

const canvas = document.getElementById('board');
const ctx = canvas.getContext('2d');
const paletteEl = document.getElementById('palette');
const stage = document.getElementById('stage');
const frame = document.getElementById('frame');
const statusEl = document.getElementById('status');
const hoverEl = document.getElementById('hover');
const coordsEl = document.getElementById('coords');
const onlineEl = document.getElementById('online');
const cooldownEl = document.getElementById('cooldown');
const timelapseBtn = document.getElementById('timelapse');
const replayInfoEl = document.getElementById('replay-info');
const heatmapBtn = document.getElementById('heatmap');
const heatLegendEl = document.getElementById('heat-legend');

let board = createBoard(SIZE); // replaced when the server tells us its size
const RGB = PALETTE.map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
let selectedColor = 3; // start on black so the first click shows up
let socket = null;

// ---- drawing ----

function drawCell(x, y, color) {
  ctx.fillStyle = PALETTE[color];
  ctx.fillRect(x, y, 1, 1);
}

// Each palette colour as one 32-bit RGBA pixel (little-endian: A B G R).
const RGBA32 = RGB.map(([r, g, b]) => ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0);
let frameImg = null; // reused: the timelapse may redraw the whole board every frame
let frame32 = null;

// The reused whole-board image, one 32-bit pixel per square.
function frameBuffer() {
  if (!frameImg || frameImg.width !== board.size) {
    frameImg = ctx.createImageData(board.size, board.size);
    frame32 = new Uint32Array(frameImg.data.buffer);
  }
  return frame32;
}

// Draws a whole board (the live one unless told otherwise) in one go.
function drawAll(cells = board.cells) {
  const px = frameBuffer();
  for (let i = 0; i < cells.length; i++) px[i] = RGBA32[cells[i]] ?? RGBA32[0];
  ctx.putImageData(frameImg, 0, 0);
}

// The canvas is one pixel per square; the server decides how many squares.
function setBoardSize(size) {
  if (size === board.size && canvas.width === size) return;
  board = createBoard(size);
  canvas.width = canvas.height = size;
  canvas.style.width = canvas.style.height = `${size}px`;
  fitToStage();
}

// ---- palette ----

function buildPalette() {
  PALETTE.forEach((hex, i) => {
    const btn = document.createElement('button');
    btn.className = 'swatch';
    btn.style.background = hex;
    btn.title = hex;
    btn.setAttribute('aria-label', `Colour ${i + 1}: ${hex}`);
    btn.dataset.color = String(i);
    btn.addEventListener('click', () => selectColor(i));
    paletteEl.appendChild(btn);
  });
  selectColor(selectedColor);
}

function selectColor(i) {
  selectedColor = i;
  for (const el of paletteEl.children) {
    el.classList.toggle('selected', Number(el.dataset.color) === i);
  }
  hoverEl.style.setProperty('--hover-color', PALETTE[i]);
}

// ---- people online ----

function setOnline(count) {
  if (count == null) {
    onlineEl.hidden = true;
    return;
  }
  onlineEl.hidden = false;
  onlineEl.querySelector('.count').textContent = String(count);
  onlineEl.querySelector('.label').textContent = count === 1 ? 'person here' : 'people here';
  onlineEl.dataset.count = String(count);
}

// ---- cooldown: "Ready" or "Next pixel in 4s" ----

// The server says how long to wait (waitMs), never a clock time, so a page
// with a wrong clock still counts down right. performance.now() can't jump.
let readyAt = 0;
let cooldownTimer = null;

const isWaiting = () => performance.now() < readyAt;

function formatWait(ms) {
  const s = Math.ceil(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function setWait(ms) {
  readyAt = performance.now() + ms;
  renderCooldown();
}

// Redraws the pill and the outline, then again when the shown second changes.
function renderCooldown() {
  clearTimeout(cooldownTimer);
  const left = readyAt - performance.now();
  const waiting = left > 0;
  cooldownEl.textContent = waiting ? `Next pixel in ${formatWait(left)}` : 'Ready';
  cooldownEl.classList.toggle('ready', !waiting);
  cooldownEl.dataset.state = waiting ? 'waiting' : 'ready';
  hoverEl.classList.toggle('waiting', waiting);
  if (waiting) cooldownTimer = setTimeout(renderCooldown, (left % 1000) + 5);
}

// A click during the wait: shake the pill instead of asking the server.
function nudgeCooldown() {
  cooldownEl.classList.remove('nudge');
  void cooldownEl.offsetWidth; // restart the animation
  cooldownEl.classList.add('nudge');
}
cooldownEl.addEventListener('animationend', () => cooldownEl.classList.remove('nudge'));

// ---- connection ----

// The board arrives as 4 bits per square, deflated (see src/snapshot.js).
async function decodeBoard(buf, size) {
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const packed = new Uint8Array(await new Response(stream).arrayBuffer());
  return window.Board.unpack4(packed, size * size);
}

function setStatus(text) {
  statusEl.textContent = text;
  statusEl.hidden = !text;
}

function connect(retryMs = 500) {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.binaryType = 'arraybuffer';
  let gotBoard = false;

  // Messages are handled strictly one after another: unpacking the board is
  // asynchronous, and pixels that arrive meanwhile must land after it.
  let inbox = Promise.resolve();
  ws.addEventListener('message', (e) => {
    inbox = inbox.then(() => handleMessage(e.data)).catch((err) => console.error(err));
  });

  async function handleMessage(data) {
    if (data instanceof ArrayBuffer) {
      // The whole board, sent once when we connect: packed and compressed.
      performance.mark('pb:board-received');
      const cells = await decodeBoard(data, board.size);
      board.cells.set(cells);
      if (!replay && !heat) drawAll(); // during a timelapse or heatmap, the live board waits off screen
      performance.measure('pb:draw-all', 'pb:board-received');
      gotBoard = true;
      socket = ws;
      setStatus('');
      canvas.dataset.ready = 'true';
      return;
    }
    const msg = JSON.parse(data);
    if (msg.type === 'board') {
      setBoardSize(msg.size); // sent just before the board itself
    } else if (msg.type === 'pixels') {
      // Everyone's new pixels, ours included, batched: x, y, color, x, y, color, ...
      const p = msg.p;
      for (let i = 0; i + 2 < p.length; i += 3) {
        if (!setPixel(board, p[i], p[i + 1], p[i + 2])) continue;
        if (heat) heatPixel(p[i], p[i + 1]);
        else if (!replay) drawCell(p[i], p[i + 1], p[i + 2]);
      }
    } else if (msg.type === 'online') {
      setOnline(msg.count);
    } else if (msg.type === 'cooldown') {
      // Sent on connect: this visitor's wait as it stands (a reload keeps it).
      cooldownEl.hidden = msg.cooldownMs === 0; // no cooldown, nothing to show
      setWait(msg.waitMs);
    } else if (msg.type === 'placed') {
      setWait(msg.waitMs);
    } else if (msg.type === 'rejected') {
      if (msg.reason === 'cooldown') {
        setWait(msg.waitMs); // e.g. another tab of ours just placed one
        nudgeCooldown();
      } else {
        console.warn('placement rejected:', msg.reason);
      }
    }
  }

  ws.addEventListener('close', () => {
    if (socket === ws) socket = null;
    setOnline(null); // unknown until we're back
    cooldownEl.hidden = true; // the server tells us again when we're back
    canvas.dataset.ready = 'false';
    setStatus('Reconnecting…');
    const next = gotBoard ? 500 : Math.min(retryMs * 2, 8000);
    setTimeout(() => connect(next), retryMs);
  });
}

// ---- zoom and pan ----

const { MAX_SCALE, DRAG_THRESHOLD, fitView, zoomAt, panBy, clampView, wheelFactor } = window.View;
let view = { scale: 1, x: 0, y: 0 };
let minScale = 1;

function stageSize() {
  return { w: stage.clientWidth, h: stage.clientHeight };
}

function applyView() {
  const { w, h } = stageSize();
  view = clampView(view, w, h, board.size);
  canvas.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  const side = board.size * view.scale;
  frame.style.transform = `translate(${view.x}px, ${view.y}px)`;
  frame.style.width = frame.style.height = `${side}px`;
  canvas.dataset.scale = view.scale.toFixed(3);
  // Zoomed out below one screen pixel per square, sharp scaling would skip
  // whole rows and columns and thin lines would look dotted; smooth scaling
  // lets every square show. From 1px per square up, squares stay sharp.
  canvas.style.imageRendering = view.scale < 1 ? 'auto' : 'pixelated';
  updateHover(); // the board moved under a still cursor
}

// ---- hover: outline the square under the cursor, show its x,y ----

const { screenToBoard } = window.View;
let pointer = null; // last mouse position, stage coordinates; null when away

function updateHover() {
  const cell = pointer && !(press && press.dragging) ? screenToBoard(view, pointer.x, pointer.y) : null;
  const x = cell && Math.floor(cell.x);
  const y = cell && Math.floor(cell.y);
  if (!cell || x < 0 || y < 0 || x >= board.size || y >= board.size) {
    hoverEl.hidden = true;
    coordsEl.hidden = true;
    return;
  }
  hoverEl.hidden = false;
  hoverEl.style.transform = `translate(${view.x + x * view.scale}px, ${view.y + y * view.scale}px)`;
  hoverEl.style.width = hoverEl.style.height = `${view.scale}px`;
  hoverEl.dataset.cell = `${x},${y}`;
  coordsEl.hidden = false;
  coordsEl.textContent = heat
    ? `(${x}, ${y}) · painted ${heat.counts[y * board.size + x]}×`
    : `(${x}, ${y})`;
}

// Hover only makes sense for a mouse or pen; a finger has no "about to".
stage.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch') return;
  const r = stage.getBoundingClientRect();
  pointer = { x: e.clientX - r.left, y: e.clientY - r.top };
  updateHover();
});
stage.addEventListener('pointerleave', () => {
  pointer = null;
  updateHover();
});

// The Timelapse and Heatmap buttons sit top left and take clicks, so the
// fitted board starts below them; otherwise, on a narrow window, the squares
// in the board's top corner couldn't be clicked. (Zoomed in, the board can
// still be panned anywhere.)
const CONTROLS_STRIP = 56;
const fitStage = () => {
  const { w, h } = stageSize();
  return fitView(w, h, board.size, 0.92, CONTROLS_STRIP);
};

function fitToStage() {
  view = fitStage();
  minScale = view.scale;
  applyView();
}

window.addEventListener('resize', () => {
  const zoomedIn = view.scale > minScale * 1.001;
  minScale = fitStage().scale;
  if (zoomedIn && view.scale >= minScale) applyView();
  else fitToStage();
});

stage.addEventListener('wheel', (e) => {
  e.preventDefault();
  const r = stage.getBoundingClientRect();
  view = zoomAt(view, wheelFactor(e.deltaY, e.deltaMode), e.clientX - r.left, e.clientY - r.top, minScale, MAX_SCALE);
  applyView();
}, { passive: false });

// ---- input: a press that moves is a drag (pan), one that doesn't is a click ----

let press = null; // { id, startX, startY, lastX, lastY, dragging }

stage.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || press) return;
  press = { id: e.pointerId, startX: e.clientX, startY: e.clientY, lastX: e.clientX, lastY: e.clientY, dragging: false };
  stage.setPointerCapture(e.pointerId);
});

stage.addEventListener('pointermove', (e) => {
  if (!press || e.pointerId !== press.id) return;
  if (!press.dragging && Math.hypot(e.clientX - press.startX, e.clientY - press.startY) > DRAG_THRESHOLD) {
    press.dragging = true;
    stage.classList.add('dragging');
    updateHover(); // hide the outline while dragging
  }
  if (press.dragging) {
    view = panBy(view, e.clientX - press.lastX, e.clientY - press.lastY);
    applyView();
  }
  press.lastX = e.clientX;
  press.lastY = e.clientY;
});

stage.addEventListener('pointerup', (e) => {
  if (!press || e.pointerId !== press.id) return;
  const { dragging, startX, startY } = press;
  endPress();
  // Place where the press started: that's the square the user aimed at,
  // even if the pointer wobbled a few pixels before release.
  if (!dragging) placeAt(startX, startY);
});

stage.addEventListener('pointercancel', endPress);

function endPress() {
  press = null;
  stage.classList.remove('dragging');
  updateHover();
}

function placeAt(clientX, clientY) {
  if (!socket || replay || heat) return;
  if (isWaiting()) return nudgeCooldown();
  const cell = screenToCell(canvas.getBoundingClientRect(), clientX, clientY, board.size);
  if (!cell) return;
  // The pixel is drawn when the server sends it back to everyone ('pixels').
  socket.send(JSON.stringify({ type: 'place', x: cell.x, y: cell.y, color: selectedColor }));
}

// ---- timelapse: the whole history, replayed from a blank board ----
//
// A player: play/pause, a scrub bar, speeds, the time of the frame on screen.
// The replayed board lives in a Timeline (timeline.js), which can jump to any
// point quickly thanks to board snapshots; this part only draws and handles
// the controls. Esc or "Back to live" returns to the live board.

const { decodeHistory, cellX, cellY, cellColor } = window.History;
const { createTimeline } = window.Timeline;
const REPLAY_MS = 20000; // at 1x the whole history plays in about this long...
const REPLAY_MIN_MS = 2000; // ...but a short one isn't stretched past 50 a second
const FULL_REDRAW_AT = 4000; // more changed squares than this: redraw the whole board

const playerEl = document.getElementById('player');
const playBtn = document.getElementById('play');
const scrubEl = document.getElementById('scrub');
const replayTimeEl = document.getElementById('replay-time');
const speedsEl = document.getElementById('speeds');

// { timeline, history, pos, playing, speed, rate, dragging, raf, last, shown }
let replay = null;

function setReplayInfo(text) {
  replayInfoEl.textContent = text;
  replayInfoEl.hidden = !text;
}

const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

async function startTimelapse() {
  if (heat) stopHeatmap();
  timelapseBtn.disabled = true;
  setReplayInfo('Loading…');
  let history;
  let timeline;
  try {
    const res = await fetch('api/history', { cache: 'no-store' });
    if (!res.ok) throw new Error(`history: HTTP ${res.status}`);
    history = decodeHistory(await res.arrayBuffer());
    if (history.size !== board.size) throw new Error('history is for another board size');
    await new Promise(requestAnimationFrame); // let "Loading…" show
    const t = performance.now();
    timeline = createTimeline(history); // one pass, taking the snapshots
    performance.measure('pb:timeline', { start: t, end: performance.now() });
  } catch (err) {
    console.error(err);
    setReplayInfo('');
    timelapseBtn.disabled = false;
    return;
  }
  // Even pace: the same number of placements every frame, however bursty the
  // real history was. rate is placements per ms at 1x.
  const duration = Math.min(REPLAY_MS, Math.max(REPLAY_MIN_MS, history.count * 20));
  replay = {
    timeline, history, pos: 0, playing: true, speed: 1, rate: history.count / duration,
    dragging: false, raf: 0, last: performance.now(), shown: -1,
  };
  scrubEl.max = String(history.count);
  setSpeed(1);
  stage.classList.add('replaying');
  playerEl.hidden = false;
  timelapseBtn.textContent = '■ Back to live';
  timelapseBtn.disabled = false;
  showAt(0, true);
  replay.raf = requestAnimationFrame(tick);
}

// Puts placement index `target` on screen: only the new squares for a small
// step forward, the whole board for anything else.
function showAt(target, redraw = false) {
  const { timeline, history } = replay;
  const r = timeline.seek(target);
  if (redraw || r.full || r.to - r.from > FULL_REDRAW_AT) {
    drawAll(timeline.cells);
  } else {
    for (let i = r.from; i < r.to; i++) {
      const v = history.cells[i];
      drawCell(cellX(v), cellY(v), cellColor(v));
    }
  }
  replay.shown = timeline.index;
}

function tick(now) {
  const dt = now - replay.last;
  replay.last = now;
  const { timeline } = replay;
  if (replay.playing && !replay.dragging) {
    replay.pos = Math.min(timeline.count, replay.pos + replay.rate * replay.speed * dt);
    if (replay.pos >= timeline.count) replay.playing = false; // stop on the last frame
  }
  if (Math.floor(replay.pos) !== replay.shown) showAt(Math.floor(replay.pos));
  renderPlayer();
  replay.raf = requestAnimationFrame(tick);
}

function renderPlayer() {
  const { timeline, playing } = replay;
  const index = timeline.index;
  const ended = !playing && index === timeline.count;
  const state = playing ? 'playing' : ended ? 'ended' : 'paused';
  if (playBtn.dataset.state !== state) {
    playBtn.dataset.state = state;
    playBtn.setAttribute('aria-label', playing ? 'Pause' : ended ? 'Play again' : 'Play');
  }
  if (!replay.dragging) scrubEl.value = String(index);
  scrubEl.style.setProperty('--progress', `${timeline.count ? (index / timeline.count) * 100 : 100}%`);
  replayTimeEl.textContent = timeline.count ? timeFormat.format(timeline.timeAt()) : 'Nothing placed yet';
  setReplayInfo(`${index.toLocaleString('en')} of ${timeline.count.toLocaleString('en')} pixels`);
  canvas.dataset.replay = state;
  canvas.dataset.replayIndex = String(index);
}

function togglePlay() {
  if (!replay) return;
  if (!replay.playing && replay.timeline.index === replay.timeline.count) replay.pos = 0; // play again
  replay.playing = !replay.playing;
  renderPlayer();
}

function setSpeed(speed) {
  if (replay) replay.speed = speed;
  for (const b of speedsEl.querySelectorAll('button')) {
    b.classList.toggle('selected', Number(b.dataset.speed) === speed);
    b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === speed));
  }
}

// Back to the live board, which kept up with everyone's pixels meanwhile.
function stopTimelapse() {
  if (!replay) return;
  cancelAnimationFrame(replay.raf);
  replay = null;
  drawAll();
  stage.classList.remove('replaying');
  playerEl.hidden = true;
  delete canvas.dataset.replay;
  delete canvas.dataset.replayIndex;
  timelapseBtn.textContent = '▶ Timelapse';
  setReplayInfo('');
  updateHover();
}

timelapseBtn.addEventListener('click', () => (replay ? stopTimelapse() : startTimelapse()));
playBtn.addEventListener('click', togglePlay);
speedsEl.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-speed]');
  if (b) setSpeed(Number(b.dataset.speed));
});

// Scrubbing: the board follows the bar while it's held; playback (if on)
// carries on from wherever it's let go.
scrubEl.addEventListener('pointerdown', () => { if (replay) replay.dragging = true; });
scrubEl.addEventListener('input', () => {
  if (!replay) return;
  const t = performance.now();
  replay.pos = Number(scrubEl.value);
  showAt(replay.pos);
  performance.measure('pb:seek', { start: t, end: performance.now() });
  renderPlayer();
});
const endDrag = () => {
  if (!replay) return;
  replay.dragging = false;
  replay.last = performance.now();
};
window.addEventListener('pointerup', endDrag); // the bar doesn't always get it
scrubEl.addEventListener('pointercancel', endDrag);
scrubEl.addEventListener('change', endDrag); // keyboard on the bar

document.addEventListener('keydown', (e) => {
  if (heat && e.key === 'Escape') return stopHeatmap();
  if (!replay) return;
  if (e.key === 'Escape') {
    stopTimelapse();
  } else if (e.key === ' ' && e.target !== scrubEl) {
    e.preventDefault(); // not also a click on a focused button
    togglePlay();
  }
});

// The controls sit on the stage: keep their presses from becoming board
// clicks or drags.
for (const el of [timelapseBtn, playerEl]) el.addEventListener('pointerdown', (e) => e.stopPropagation());

// ---- heatmap: how many times each square has been painted ----
//
// A debug view, counted from the same history as the timelapse. While it's
// on, new pixels add to the counts as they arrive. The history may be a few
// seconds old (the server reuses it briefly), so the very latest pixels can
// be missing from the counts.

const { countPaints, heatColors, hottest, midCount, RAMP } = window.Heatmap;
const HEAT_RESCALE_MS = 500; // a new busiest square redraws the scale at most this often

let heat = null; // { counts, max, hot, rgba32, css, rescaleTimer }

heatLegendEl.querySelector('.ramp').style.background =
  `linear-gradient(to right, ${RAMP.map(([t, hex]) => `${hex} ${t * 100}%`).join(', ')})`;

async function startHeatmap() {
  if (replay) stopTimelapse();
  heatmapBtn.disabled = true;
  let counts;
  try {
    const t0 = performance.now();
    const res = await fetch('api/history', { cache: 'no-store' });
    if (!res.ok) throw new Error(`history: HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    const t1 = performance.now();
    const history = decodeHistory(buf);
    if (history.size !== board.size) throw new Error('history is for another board size');
    const t2 = performance.now();
    counts = countPaints(history, board.size);
    performance.measure('pb:heat-download', { start: t0, end: t1 });
    performance.measure('pb:heat-decode', { start: t1, end: t2 });
    performance.measure('pb:heat-count', { start: t2, end: performance.now() });
  } catch (err) {
    console.error(err);
    heatmapBtn.disabled = false;
    return;
  }
  const { index, count } = hottest(counts);
  heat = { counts, max: count, hot: index, rgba32: null, css: null, rescaleTimer: 0 };
  const t3 = performance.now();
  rescaleHeat();
  performance.measure('pb:heat-draw', { start: t3, end: performance.now() });
  stage.classList.add('heatmap');
  heatmapBtn.classList.add('on');
  heatmapBtn.setAttribute('aria-pressed', 'true');
  heatmapBtn.disabled = false;
  canvas.dataset.heatmap = 'on';
  updateHover();
}

// Colours for every count up to the busiest square's, then the whole board.
function rescaleHeat() {
  const colors = heatColors(Math.max(1, heat.max));
  heat.rgba32 = colors.map(([r, g, b]) => ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0);
  heat.css = colors.map(([r, g, b]) => `rgb(${r},${g},${b})`);
  const px = frameBuffer();
  const { counts, rgba32 } = heat;
  for (let i = 0; i < counts.length; i++) px[i] = rgba32[counts[i]];
  ctx.putImageData(frameImg, 0, 0);
  heatLegendEl.querySelector('.hi').textContent = `${heat.max}×`;
  heatLegendEl.querySelector('.hot').textContent =
    `busiest (${heat.hot % board.size}, ${Math.floor(heat.hot / board.size)})`;
  heatLegendEl.hidden = false;
  heatLegendEl.title = `Log scale: ${midCount(heat.max)}× is halfway along`;
  canvas.dataset.heatMax = String(heat.max);
}

// A live pixel while the heatmap is on: one more paint for that square.
function heatPixel(x, y) {
  const i = y * board.size + x;
  const c = ++heat.counts[i];
  if (c > heat.max) {
    // A new busiest square: the whole scale shifts, so redraw it (not too often).
    heat.max = c;
    heat.hot = i;
    if (!heat.rescaleTimer) {
      heat.rescaleTimer = setTimeout(() => { if (heat) { heat.rescaleTimer = 0; rescaleHeat(); } }, HEAT_RESCALE_MS);
    }
  }
  ctx.fillStyle = heat.css[Math.min(c, heat.css.length - 1)];
  ctx.fillRect(x, y, 1, 1);
}

function stopHeatmap() {
  if (!heat) return;
  clearTimeout(heat.rescaleTimer);
  heat = null;
  drawAll();
  stage.classList.remove('heatmap');
  heatmapBtn.classList.remove('on');
  heatmapBtn.setAttribute('aria-pressed', 'false');
  heatLegendEl.hidden = true;
  delete canvas.dataset.heatmap;
  delete canvas.dataset.heatMax;
  updateHover();
}

heatmapBtn.addEventListener('click', () => (heat ? stopHeatmap() : startHeatmap()));
heatmapBtn.addEventListener('pointerdown', (e) => e.stopPropagation());

buildPalette();
setBoardSize(SIZE);
fitToStage();
drawAll();
setStatus('Connecting…');
connect();
