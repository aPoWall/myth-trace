// A and B belong to the currently loaded film. The element's media clock is authoritative.
export function bindClipPhrase(panel, video) {
  const position = panel.querySelector('[data-clip-position]');
  const clock = panel.querySelector('[data-clip-clock]');
  const markIn = panel.querySelector('[data-clip-mark-in]');
  const markOut = panel.querySelector('[data-clip-mark-out]');
  const repeat = panel.querySelector('[data-clip-repeat]');
  const status = panel.querySelector('[data-clip-range-status]');
  let start = null;
  let end = null;
  let enabled = false;
  let boundaryTimer = null;

  function timeLabel(seconds) {
    const ticks = Math.round(seconds * 100);
    return Math.floor(ticks / 6000) + ':' + ((ticks % 6000) / 100).toFixed(2).padStart(5, '0');
  }
  function duration() {
    return Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  }
  function render() {
    const length = duration();
    const now = video.currentTime || 0;
    position.disabled = markIn.disabled = !length;
    position.max = String(length || 1);
    position.value = String(now);
    clock.value = timeLabel(now);
    position.setAttribute('aria-valuetext', timeLabel(now));
    markOut.disabled = !length || start === null || now - start < .2;
    repeat.disabled = !length || end === null;
    repeat.setAttribute('aria-pressed', String(enabled));
    status.value = start === null ? '' : 'A ' + timeLabel(start)
      + (end === null ? ' · choose the end' : ' – B ' + timeLabel(end) + (enabled ? ' · repeating' : ''));
  }
  function cancelBoundary() {
    clearTimeout(boundaryTimer);
    boundaryTimer = null;
  }
  function checkBoundary() {
    cancelBoundary();
    if (!enabled || video.paused || video.seeking || video.playbackRate <= 0) return;
    if (video.currentTime >= end) {
      video.currentTime = start;
      return;
    }
    boundaryTimer = setTimeout(checkBoundary, Math.max(20, (end - video.currentTime) * 1000 / video.playbackRate));
  }
  function setRepeat(value) {
    enabled = value;
    video.loop = !value;
    if (enabled && (video.currentTime < start || video.currentTime >= end)) video.currentTime = start;
    checkBoundary();
    render();
  }
  function reset() {
    start = end = null;
    setRepeat(false);
  }
  markIn.onclick = () => {
    start = video.currentTime;
    if (end !== null && end - start < .2) end = null;
    setRepeat(enabled && end !== null);
  };
  markOut.onclick = () => {
    if (start === null || video.currentTime - start < .2) return;
    end = video.currentTime;
    setRepeat(enabled);
  };
  repeat.onclick = () => { if (end !== null) setRepeat(!enabled); };
  position.oninput = () => {
    const target = Math.min(duration(), Number(position.value));
    if (enabled && (target < start || target >= end)) setRepeat(false);
    video.currentTime = target;
    render();
  };
  video.addEventListener('ended', () => {
    if (!enabled) return;
    video.currentTime = start;
    void video.play().catch(render);
  });
  for (const event of ['timeupdate', 'seeked', 'play', 'ratechange', 'durationchange']) {
    video.addEventListener(event, () => { checkBoundary(); render(); });
  }
  for (const event of ['seeking', 'pause', 'waiting']) video.addEventListener(event, cancelBoundary);
  video.addEventListener('playing', checkBoundary);
  video.addEventListener('emptied', render);
  reset();
  function playRange(from, to) {
    if (from < 0 || to > duration() || to - from < .2) return false;
    start = from;
    end = to;
    video.currentTime = from;
    setRepeat(true);
    return true;
  }
  return { reset, playRange, range: () => enabled ? { start, end } : null };
}
