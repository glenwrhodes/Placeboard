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

const board = createBoard(SIZE);
const RGB = PALETTE.map((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)));
let selectedColor = 3; // start on black so the first click shows up
let socket = null;

// ---- drawing ----

function drawCell(x, y, color) {
  ctx.fillStyle = PALETTE[color];
  ctx.fillRect(x, y, 1, 1);
}

function drawAll() {
  const img = ctx.createImageData(SIZE, SIZE);
  for (let i = 0; i < board.cells.length; i++) {
    const [r, g, b] = RGB[board.cells[i]] || RGB[0];
    img.data[i * 4] = r;
    img.data[i * 4 + 1] = g;
    img.data[i * 4 + 2] = b;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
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

// ---- connection ----

function setStatus(text) {
  statusEl.textContent = text;
  statusEl.hidden = !text;
}

function connect(retryMs = 500) {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.binaryType = 'arraybuffer';
  let gotBoard = false;

  ws.addEventListener('message', (e) => {
    if (e.data instanceof ArrayBuffer) {
      // The whole board, sent once when we connect.
      const cells = new Uint8Array(e.data);
      if (cells.length !== board.cells.length) return;
      board.cells.set(cells);
      drawAll();
      gotBoard = true;
      socket = ws;
      setStatus('');
      canvas.dataset.ready = 'true';
      return;
    }
    const msg = JSON.parse(e.data);
    if (msg.type === 'pixel') {
      // Anyone's pixel, ours included: the server sends each one to every page.
      if (setPixel(board, msg.x, msg.y, msg.color)) drawCell(msg.x, msg.y, msg.color);
    } else if (msg.type === 'online') {
      setOnline(msg.count);
    } else if (msg.type === 'rejected') {
      console.warn('placement rejected:', msg.reason);
    }
  });

  ws.addEventListener('close', () => {
    if (socket === ws) socket = null;
    setOnline(null); // unknown until we're back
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
  view = clampView(view, w, h, SIZE);
  canvas.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  const side = SIZE * view.scale;
  frame.style.transform = `translate(${view.x}px, ${view.y}px)`;
  frame.style.width = frame.style.height = `${side}px`;
  canvas.dataset.scale = view.scale.toFixed(3);
  updateHover(); // the board moved under a still cursor
}

// ---- hover: outline the square under the cursor, show its x,y ----

const { screenToBoard } = window.View;
let pointer = null; // last mouse position, stage coordinates; null when away

function updateHover() {
  const cell = pointer && !(press && press.dragging) ? screenToBoard(view, pointer.x, pointer.y) : null;
  const x = cell && Math.floor(cell.x);
  const y = cell && Math.floor(cell.y);
  if (!cell || x < 0 || y < 0 || x >= SIZE || y >= SIZE) {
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
  view = fitView(w, h, SIZE);
  minScale = view.scale;
  applyView();
}

window.addEventListener('resize', () => {
  const zoomedIn = view.scale > minScale * 1.001;
  const { w, h } = stageSize();
  minScale = fitView(w, h, SIZE).scale;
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
  if (!socket) return;
  const cell = screenToCell(canvas.getBoundingClientRect(), clientX, clientY, SIZE);
  if (!cell) return;
  // The pixel is drawn when the server sends it back to everyone ('pixel').
  socket.send(JSON.stringify({ type: 'place', x: cell.x, y: cell.y, color: selectedColor }));
}

buildPalette();
fitToStage();
drawAll();
setStatus('Connecting…');
connect();
