// Copy camera pixels only on an explicit freeze action; never retain the stream.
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
