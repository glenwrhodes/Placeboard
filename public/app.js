const { SIZE, PALETTE, createBoard, setPixel, screenToCell } = window.Board;

const canvas = document.getElementById('board');
const ctx = canvas.getContext('2d');
const paletteEl = document.getElementById('palette');

const board = createBoard(SIZE);
let selectedColor = 3; // start on black so the first click shows up

function drawCell(x, y, color) {
  ctx.fillStyle = PALETTE[color];
  ctx.fillRect(x, y, 1, 1);
}

function drawAll() {
  ctx.fillStyle = PALETTE[0];
  ctx.fillRect(0, 0, SIZE, SIZE);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const c = board.cells[y * SIZE + x];
      if (c !== 0) drawCell(x, y, c);
    }
  }
}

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

canvas.addEventListener('click', (e) => {
  const cell = screenToCell(canvas.getBoundingClientRect(), e.clientX, e.clientY, SIZE);
  if (!cell) return;
  if (setPixel(board, cell.x, cell.y, selectedColor)) drawCell(cell.x, cell.y, selectedColor);
});

buildPalette();
drawAll();
