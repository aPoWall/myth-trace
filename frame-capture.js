// Invert the centered object-fit: cover transform used to project a film onto the stage.
export function filmSourceBox(box, cover) {
  if (!box || !cover || !(cover[2] > 0) || !(cover[3] > 0)) return null;
  return { x: (box.x - cover[0]) / cover[2], y: (box.y - cover[1]) / cover[3],
    w: box.w / cover[2], h: box.h / cover[3] };
}

// Copy the selected video only on an explicit freeze action.
export function captureFrame(video, createCanvas = () => document.createElement('canvas')) {
  if (!video || video.readyState < 2 || !(video.videoWidth > 0) || !(video.videoHeight > 0)) return null;
  const canvas = createCanvas();
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  try { ctx.drawImage(video, 0, 0); } catch { return null; }
  return canvas;
}
