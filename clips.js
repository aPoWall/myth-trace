import { pigmentFilm } from './frame-capture.js?v=pigment-freeze-20261205.1';
import { createPlaybackMeter } from './playback-meter.js?v=clip-scan-20261205.1';
import { bindClipPhrase } from './clip-phrase.js?v=pigment-chapters-20261205.1';

export function bindClips({ panel, localVideo, session, useLocal, onPerformerSource, onShown, onEffects, onCueChange, readRehearsal }) {
  const phrase = bindClipPhrase(panel, localVideo);
  let blobUrl = '';
  let localSource = '';
  const danceUrl = pigmentFilm.url;
  let pendingCue = null;
  let recalledCue = null;
  let managed = false;
  let generation = 0;
  let audioRoute;
  let meter;
  function releaseMeter() {
    meter?.disconnect();
    meter = null;
  }
  function readSoundtrack() {
    if (!audioRoute || !localSource || localVideo.paused || localVideo.muted || localVideo.seeking ||
        localVideo.readyState < 2 || !Number.isFinite(localVideo.duration) || !localVideo.duration ||
        audioRoute.gain.gain.value <= 0) return null;
    meter ||= createPlaybackMeter(audioRoute.gain);
    return meter.read(localVideo.currentTime / localVideo.duration);
  }
  const find = selector => panel.querySelector(selector);
  const readout = find('[data-clip-status]');
  const playButton = find('[data-clip-play]');
  const trackButton = find('[data-clip-track]');
  const performerButton = find('[data-clip-performer]');
  function followPerformer() {
    onPerformerSource(performerButton.getAttribute('aria-pressed') === 'true' && localSource ? localVideo : null);
  }
  performerButton.addEventListener('click', () => {
    performerButton.setAttribute('aria-pressed', String(performerButton.getAttribute('aria-pressed') !== 'true'));
    followPerformer();
  });
  const danceButton = find('[data-clip-dance]');
  const effects = find('[data-clip-effects]');
  const gain = find('[data-clip-gain]');
  void fetch(danceUrl, { method: 'HEAD', cache: 'no-store' }).then(response => {
    danceButton.hidden = !(response.ok && response.headers.get('Content-Type')?.startsWith('video/'));
  }).catch(() => {});
  try {
    const saved = localStorage.getItem('mythtrace.clip-effects');
    if (saved !== null) effects.value = saved;
  } catch {}
  onEffects(Number(effects.value));
  effects.addEventListener('input', () => {
    onEffects(Number(effects.value));
    try { localStorage.setItem('mythtrace.clip-effects', effects.value); } catch {}
  });
  const stopButton = find('[data-clip-stop]');
  function close({ keepPerformer = false } = {}) {
    generation++;
    pendingCue = recalledCue = null;
    managed = false;
    onCueChange?.(false);
    if (!keepPerformer) performerButton.setAttribute('aria-pressed', 'false');
    onPerformerSource(null);
    releaseMeter();
    localVideo.pause();
    phrase.reset();
    localVideo.hidden = true;
    useLocal(null);
    playButton.disabled = stopButton.disabled = true;
    if (localSource) {
      localSource = '';
      localVideo.removeAttribute('src');
      localVideo.load();
    }
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = '';
    readout.textContent = 'Video off · camera';
    onShown('off');
  }
  stopButton.addEventListener('click', close);
  const updatePlay = () => { playButton.textContent = localVideo.paused ? 'play' : 'pause'; };
  localVideo.addEventListener('play', updatePlay);
  localVideo.addEventListener('pause', updatePlay);
  localVideo.addEventListener('error', () => {
    if (!localSource || !localVideo.error) return;
    if (managed) close();
    readout.textContent = 'The browser could not play this file. Try MP4 (H.264) or WebM.';
  });
  playButton.addEventListener('click', () => {
    if (localVideo.paused) void Promise.all([localVideo.play(), connectSound(localSource)]).catch(error => { if (localSource) readout.textContent = error.message; });
    else localVideo.pause();
  });
  trackButton.addEventListener('click', () => {
    const enabled = trackButton.getAttribute('aria-pressed') !== 'true';
    trackButton.setAttribute('aria-pressed', String(enabled));
    if (localSource) useLocal(localVideo, enabled);
  });
  gain.addEventListener('input', () => { if (audioRoute) audioRoute.gain.gain.value = Number(gain.value); });
  let audioRouteRequest;
  async function showFile(url, name) {
    const request = ++generation;
    phrase.reset();
    localSource = url;
    localVideo.src = url;
    localVideo.hidden = false;
    localVideo.loop = true;
    playButton.disabled = stopButton.disabled = false;
    useLocal(localVideo, trackButton.getAttribute('aria-pressed') === 'true');
    followPerformer();
    onShown('local');
    readout.textContent = `Opening ${name}…`;
    try {
      await Promise.all([localVideo.play(), connectSound(url)]);
      if (generation === request) readout.textContent = `${name} · full-stage video`;
    } catch (error) {
      if (generation === request) {
        if (managed) close();
        readout.textContent = `Stage video · ${error.message}`;
      }
    }
  }
  async function connectSound(url) {
    audioRouteRequest ||= session.routeMediaElement(localVideo).catch(error => { audioRouteRequest = null; throw error; });
    audioRoute = await audioRouteRequest;
    if (localSource !== url) return;
    audioRoute.gain.gain.value = Number(gain.value);
  }
  danceButton.addEventListener('click', () => {
    close({ keepPerformer: true });
    void showFile(danceUrl, 'DSCF4882 · dance');
  });
  find('[data-clip-file]').addEventListener('change', event => {
    const file = event.target.files?.[0];
    if (!file) return;
    close({ keepPerformer: true });
    blobUrl = URL.createObjectURL(file);
    void showFile(blobUrl, file.name);
    event.target.value = '';
  });
  localVideo.addEventListener('loadedmetadata', () => {
    if (!pendingCue || localSource !== danceUrl || !localVideo.readyState) return;
    const cue = pendingCue;
    pendingCue = null;
    if (!phrase.playRange(cue.start, cue.end)) {
      close();
      readout.textContent = 'This phrase is outside the film.';
    }
  });
  function playCue(cue, kind = 'dance') {
    close();
    managed = true;
    pendingCue = cue;
    performerButton.setAttribute('aria-pressed', String(cue.performer));
    onCueChange?.(true, kind);
    void showFile(danceUrl, 'DSCF4882 · dance');
  }
  function exportCue() {
    if (!localSource) return recalledCue;
    if (localSource !== danceUrl) return null;
    const range = phrase.range() || pendingCue;
    const rehearsal = readRehearsal?.();
    return range ? { ...(rehearsal ? { rehearsal } : {}), source: 'dance-4882', start: range.start, end: range.end,
      performer: performerButton.getAttribute('aria-pressed') === 'true' } : null;
  }
  function recallCue(cue) {
    if (managed) close();
    recalledCue = cue;
  }
  return { close, showFile, playCue, exportCue, recallCue, readSoundtrack, releaseMeter, isLocal: () => Boolean(localSource), isPlaying: url => localSource === url };
}
