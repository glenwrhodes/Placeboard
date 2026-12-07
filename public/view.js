// Zoom and pan maths, shared by the browser (global `View`) and Node tests.
// A view is { scale, x, y }: a board cell (cx, cy) is drawn on screen at
// (x + cx * scale, y + cy * scale), in CSS pixels relative to the stage.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.View = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const MAX_SCALE = 48; // screen pixels per board cell when fully zoomed in
  const DRAG_THRESHOLD = 5; // pointer moves under this many pixels still count as a click

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // The whole board, centred, filling `fill` of the stage's shorter side.
  // `top` keeps a strip at the top free (for controls that take clicks): the
  // board is fitted and centred in the space below it.
  function fitView(stageW, stageH, size, fill = 0.92, top = 0) {
    const h = stageH - top;
    const scale = (Math.min(stageW, h) * fill) / size;
    return { scale, x: (stageW - size * scale) / 2, y: top + (h - size * scale) / 2 };
  }

  // Zooms by `factor`, keeping the board point under (px, py) under it.
  function zoomAt(view, factor, px, py, minScale, maxScale = MAX_SCALE) {
    const scale = clamp(view.scale * factor, minScale, maxScale);
    const k = scale / view.scale;
    return { scale, x: px - (px - view.x) * k, y: py - (py - view.y) * k };
  }

  function panBy(view, dx, dy) {
    return { scale: view.scale, x: view.x + dx, y: view.y + dy };
  }

  // Keeps at least `keep` pixels of the board on screen on each axis,
  // so the board can't be dragged away and lost.
  function clampView(view, stageW, stageH, size, keep = 80) {
    const w = size * view.scale;
    const k = Math.min(keep, w);
    return {
      scale: view.scale,
      x: clamp(view.x, k - w, stageW - k),
      y: clamp(view.y, k - w, stageH - k),
    };
  }

  // A stage point in board coordinates (fractional; floor it for a cell).
  function screenToBoard(view, sx, sy) {
    return { x: (sx - view.x) / view.scale, y: (sy - view.y) / view.scale };
  }

  // Wheel delta to a zoom factor. Works for mice (big steps) and trackpads
  // (many small ones); deltaMode 1 = lines, 2 = pages.
  function wheelFactor(deltaY, deltaMode = 0) {
    const px = deltaMode === 1 ? deltaY * 16 : deltaMode === 2 ? deltaY * 400 : deltaY;
    return Math.exp(-clamp(px, -300, 300) * 0.0015);
  }

  return { MAX_SCALE, DRAG_THRESHOLD, fitView, zoomAt, panBy, clampView, screenToBoard, wheelFactor };
});
