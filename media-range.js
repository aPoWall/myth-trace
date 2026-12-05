// Recheck the media clock when playback, speed or seeking changes.
export function bindMediaRange(video, readRange) {
  let boundaryTimer = null;
  function cancelBoundary() {
    clearTimeout(boundaryTimer);
    boundaryTimer = null;
  }
  function checkBoundary() {
    cancelBoundary();
    const range = readRange();
    if (!range || video.paused || video.seeking || video.playbackRate <= 0) return;
    if (video.currentTime >= range.end) {
      video.currentTime = range.start;
      return;
    }
    boundaryTimer = setTimeout(checkBoundary, Math.max(20, (range.end - video.currentTime) * 1000 / video.playbackRate));
  }
  video.addEventListener('ended', () => {
    const range = readRange();
    if (!range) return;
    video.currentTime = range.start;
    void video.play().catch(() => {});
  });
  for (const event of ['timeupdate', 'seeked', 'play', 'playing', 'ratechange', 'durationchange']) {
    video.addEventListener(event, checkBoundary);
  }
  for (const event of ['seeking', 'pause', 'waiting', 'emptied']) video.addEventListener(event, cancelBoundary);
  return checkBoundary;
}
