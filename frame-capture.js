// Map a stage selection into the film using the current projected rectangle.
export function filmSourceBox(box, cover) {
  if (!box || !cover || !(cover[2] > 0) || !(cover[3] > 0)) return null;
  return { x: (box.x - cover[0]) / cover[2], y: (box.y - cover[1]) / cover[3],
    w: box.w / cover[2], h: box.h / cover[3] };
}

// A drawn rectangle may cross the letterbox. Store just the part on the film.
export function visibleFilmRegion(box, cover) {
  const film = filmSourceBox(box, cover);
  if (!film) return null;
  const x = Math.max(0, film.x), y = Math.max(0, film.y);
  const right = Math.min(1, film.x + film.w), bottom = Math.min(1, film.y + film.h);
  return right > x && bottom > y ? { x, y, w: right - x, h: bottom - y } : null;
}

export function projectFilmRegion(region, cover) {
  return { x: cover[0] + region.x * cover[2], y: cover[1] + region.y * cover[3],
    w: region.w * cover[2], h: region.h * cover[3] };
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


// DSCF4882 stage master is a constant-rate, 934-frame film.
export const pigmentFilm = Object.freeze({ url: './assets/dance-4882-stage.mp4', fps: 24, frames: 934 });

export function decodePigmentFrame(index, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const decoder = document.createElement('video');
    decoder.muted = decoder.playsInline = true;
    decoder.preload = 'auto';
    function finish(pixels) {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      decoder.onloadedmetadata = decoder.onseeked = decoder.onerror = null;
      decoder.removeAttribute('src');
      decoder.load();
      if (pixels) resolve(pixels);
      else reject(signal.reason || new Error('Film frame could not be decoded'));
    }
    const abort = () => finish(null);
    const timeout = setTimeout(abort, 15000);
    signal.addEventListener('abort', abort, { once: true });
    decoder.onloadedmetadata = () => { decoder.currentTime = (index + 0.5) / pigmentFilm.fps; };
    decoder.onseeked = () => finish(captureFrame(decoder));
    decoder.onerror = abort;
    decoder.src = pigmentFilm.url;
  });
}
