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

let board = createBoard(SIZE); // replaced when the server tells us its size
const RGB = PALETTE.map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
let selectedColor = 3; // start on black so the first click shows up
let socket = null;

// ---- drawing ----

function drawCell(x, y, color) {
  ctx.fillStyle = PALETTE[color];
  ctx.fillRect(x, y, 1, 1);
}

function drawAll() {
  const img = ctx.createImageData(board.size, board.size);
  for (let i = 0; i < board.cells.length; i++) {
    const [r, g, b] = RGB[board.cells[i]] || RGB[0];
    img.data[i * 4] = r;
    img.data[i * 4 + 1] = g;
    img.data[i * 4 + 2] = b;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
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
      if (!replay) drawAll(); // during a timelapse, the live board waits off screen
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
        if (setPixel(board, p[i], p[i + 1], p[i + 2]) && !replay) drawCell(p[i], p[i + 1], p[i + 2]);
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
  coordsEl.textContent = `(${x}, ${y})`;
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

function fitToStage() {
  const { w, h } = stageSize();
  view = fitView(w, h, board.size);
  minScale = view.scale;
  applyView();
}

window.addEventListener('resize', () => {
  const zoomedIn = view.scale > minScale * 1.001;
  const { w, h } = stageSize();
  minScale = fitView(w, h, board.size).scale;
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
  if (!socket || replay) return;
  if (isWaiting()) return nudgeCooldown();
  const cell = screenToCell(canvas.getBoundingClientRect(), clientX, clientY, board.size);
  if (!cell) return;
  // The pixel is drawn when the server sends it back to everyone ('pixels').
  socket.send(JSON.stringify({ type: 'place', x: cell.x, y: cell.y, color: selectedColor }));
}

// ---- timelapse: the whole history, replayed from a blank board ----

const { decodeHistory, cellX, cellY, cellColor } = window.History;
const REPLAY_MS = 20000; // the whole history plays in about this long...
const REPLAY_MIN_MS = 2000; // ...but a short one isn't stretched past 50 a second
const REPLAY_HOLD_MS = 1000; // the last frame stays up this long
let replay = null; // { history, index, start, duration, raf, hold }

function setReplayInfo(text) {
  replayInfoEl.textContent = text;
  replayInfoEl.hidden = !text;
}

async function startTimelapse() {
  timelapseBtn.disabled = true;
  setReplayInfo('Loading…');
  let history;
  try {
    const res = await fetch('api/history', { cache: 'no-store' });
    if (!res.ok) throw new Error(`history: HTTP ${res.status}`);
    history = decodeHistory(await res.arrayBuffer());
    if (history.size !== board.size) throw new Error('history is for another board size');
  } catch (err) {
    console.error(err);
    setReplayInfo('');
    timelapseBtn.disabled = false;
    return;
  }
  // Even pace: the same number of placements every frame, however bursty the
  // real history was.
  const duration = Math.min(REPLAY_MS, Math.max(REPLAY_MIN_MS, history.count * 20));
  replay = { history, index: 0, start: performance.now(), duration, raf: 0, hold: 0 };
  ctx.fillStyle = PALETTE[0];
  ctx.fillRect(0, 0, board.size, board.size);
  stage.classList.add('replaying');
  canvas.dataset.replay = 'playing';
  timelapseBtn.textContent = '■ Back to live';
  timelapseBtn.disabled = false;
  replay.raf = requestAnimationFrame(stepReplay);
}

function stepReplay(now) {
  const { history } = replay;
  const t = Math.min(1, Math.max(0, now - replay.start) / replay.duration);
  const target = Math.round(history.count * t);
  for (; replay.index < target; replay.index++) {
    const v = history.cells[replay.index];
    drawCell(cellX(v), cellY(v), cellColor(v));
  }
  canvas.dataset.replayIndex = String(replay.index);
  setReplayInfo(`${replay.index.toLocaleString('en')} of ${history.count.toLocaleString('en')} pixels`);
  if (t < 1) {
    replay.raf = requestAnimationFrame(stepReplay);
  } else {
    canvas.dataset.replay = 'done';
    replay.hold = setTimeout(stopTimelapse, REPLAY_HOLD_MS);
  }
}

// Back to the live board, which kept up with everyone's pixels meanwhile.
function stopTimelapse() {
  if (!replay) return;
  cancelAnimationFrame(replay.raf);
  clearTimeout(replay.hold);
  replay = null;
  drawAll();
  stage.classList.remove('replaying');
  delete canvas.dataset.replay;
  timelapseBtn.textContent = '▶ Timelapse';
  setReplayInfo('');
  updateHover();
}

timelapseBtn.addEventListener('click', () => (replay ? stopTimelapse() : startTimelapse()));
// The button sits on the stage: keep its presses from becoming board clicks or drags.
timelapseBtn.addEventListener('pointerdown', (e) => e.stopPropagation());

buildPalette();
setBoardSize(SIZE);
fitToStage();
drawAll();
setStatus('Connecting…');
connect();
