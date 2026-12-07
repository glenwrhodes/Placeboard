const { SIZE, PALETTE, createBoard, setPixel, screenToCell } = window.Board;

const canvas = document.getElementById('board');
const ctx = canvas.getContext('2d');
const paletteEl = document.getElementById('palette');
const statusEl = document.getElementById('status');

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
    } else if (msg.type === 'rejected') {
      console.warn('placement rejected:', msg.reason);
    }
  });

  ws.addEventListener('close', () => {
    if (socket === ws) socket = null;
    canvas.dataset.ready = 'false';
    setStatus('Reconnecting…');
    const next = gotBoard ? 500 : Math.min(retryMs * 2, 8000);
    setTimeout(() => connect(next), retryMs);
  });
}

// ---- input ----

canvas.addEventListener('click', (e) => {
  if (!socket) return;
  const cell = screenToCell(canvas.getBoundingClientRect(), e.clientX, e.clientY, SIZE);
  if (!cell) return;
  // The pixel is drawn when the server sends it back to everyone ('pixel').
  socket.send(JSON.stringify({ type: 'place', x: cell.x, y: cell.y, color: selectedColor }));
});

buildPalette();
drawAll();
setStatus('Connecting…');
connect();
