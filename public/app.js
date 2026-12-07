const BOARD_SIZE = 256;
const BLANK = '#ffffff';

const canvas = document.getElementById('board');
const ctx = canvas.getContext('2d');

ctx.fillStyle = BLANK;
ctx.fillRect(0, 0, BOARD_SIZE, BOARD_SIZE);
