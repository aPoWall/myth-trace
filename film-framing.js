// Authored camera move for the 29.5–32 s gesture in DSCF4882.
// Coordinates are normalized to the source film. The opening and closing
// views match so the loop can wrap without a jump in framing.
function ease(value) {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
}

export function filmPlacement(sourceWidth, sourceHeight, width, height, time, view) {
  const contain = Math.min(width / sourceWidth, height / sourceHeight);
  const close = view === 'close';
  const scale = view === 'cover' ? Math.max(width / sourceWidth, height / sourceHeight)
    : close ? Math.min(contain * 1.4, 1.1 * height / sourceHeight) : contain;
  const w = sourceWidth * scale, h = sourceHeight * scale;
  let x = (width - w) / 2, y = (height - h) / 2;
  if (close) {
    const move = ease((time - 30.24) / .54) * (1 - ease((time - 31.48) / .52));
    const center = .35 + .253 * move;
    if (w > width) x = Math.max(width - w, Math.min(0, width / 2 - center * w));
    // Keep the bottom edge: the fingertips reach it late in this take.
    if (h > height) y = height - h;
  }
  return { x, y, w, h, zoom: scale / contain };
}

export function filmTransform(box, width, height) {
  const dx = (box.x + box.w / 2) / width - .5;
  const dy = (box.y + box.h / 2) / height - .5;
  return 'translate(' + (dx * 100).toFixed(4) + '%, ' + (dy * 100).toFixed(4) +
    '%) scale(' + box.zoom.toFixed(5) + ')';
}
