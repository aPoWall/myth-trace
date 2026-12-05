// Passive: only inspect the stream already attached to the performer video.
// Prefer the decoded-frame counter; older browsers expose only playback time.
export function createCameraStateReader(video, sourceState) {
  const maxFrameGapMs = 1800;
  let previousTrack = null, previousCounter = null, lastFrameAt = -Infinity;
  let callback = null, observingSince = 0;
  function clear() {
    if (callback !== null) video.cancelVideoFrameCallback?.(callback);
    callback = null;
    previousTrack = null;
    previousCounter = null;
    lastFrameAt = -Infinity;
  }
  return function readCameraState() {
    const {camera, pending, manualStop, preview} = sourceState();
    if (manualStop || preview) {
      clear();
      return {state: manualStop ? 'stopped' : 'preview'};
    }
    const now = performance.now();
    const track = video.srcObject?.getVideoTracks?.().find(t => t.readyState === 'live' && t.enabled && !t.muted);
    if (!camera.active || !track || video.readyState < 2 || video.paused || video.ended || !video.videoWidth || !video.videoHeight) {
      clear();
      return {state: pending ? 'starting' : 'unavailable'};
    }
    const decoded = video.getVideoPlaybackQuality?.().totalVideoFrames;
    const counter = Number.isFinite(decoded) ? decoded : video.currentTime;
    if (track !== previousTrack) {
      clear();
      previousTrack = track;
      observingSince = now;
    }
    if (callback === null && video.requestVideoFrameCallback) {
      callback = video.requestVideoFrameCallback(timestamp => {
        if (previousTrack !== track) return;
        callback = null;
        lastFrameAt = timestamp;
      });
    }
    if (previousCounter !== null && counter > previousCounter) lastFrameAt = now;
    previousCounter = counter;
    if (now - lastFrameAt <= maxFrameGapMs) return {state: 'live'};
    const awaitingFirstFrame = lastFrameAt === -Infinity && now - observingSince < maxFrameGapMs;
    return {state: pending || awaitingFirstFrame ? 'starting' : 'unavailable'};
  };
}
