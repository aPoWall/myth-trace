import { createVoiceLooper } from './voice-looper.js?v=clip-scan-20261205.1';

export function bindVoiceLoopPanel({ root, micSelect, session, config, refreshDevices, saveLoop, onVisibilityChange, onCaptureChange }) {
  const button = name => root.querySelector('[data-loop-' + name + ']');
  const record = button('record');
  const device = button('device');
  const effect = button('effect');
  const status = button('status');
  const openers = [...document.querySelectorAll('[data-loop-open]')];
  const clock = button('clock');
  const clockRow = clock.closest('label');
  let clockFrame = null;
  let opener = null;
  let revision = 0;
  let savedRevision = -1;
  let saving = false;
  let notice = '';
  let clearRequested = false;
  let press = null;

  const engine = createVoiceLooper({
    config, getAudioContext: session.getAudioContext, getOutputDestination: session.getOutputDestination,
    onStatus(state) {
      onCaptureChange?.(['requesting', 'recording', 'finishing'].includes(state.phase), state);
      if (['layer-added', 'layer-removed', 'cleared', 'effect-changed'].includes(state.lastEvent)) revision++;
      notice = '';
      clearRequested = false;
      render(state);
      if (state.lastEvent === 'recording') void refreshDevices();
    },
  });

  function syncDevices() {
    device.replaceChildren(...Array.from(micSelect.options, option => option.cloneNode(true)));
    device.value = micSelect.value;
  }

  function drawClock() {
    clock.value = engine.getPositionSeconds();
    clockFrame = requestAnimationFrame(drawClock);
  }

  function syncClock(playing, duration) {
    clockRow.hidden = root.hidden || !playing || !duration;
    if (clockRow.hidden) {
      if (clockFrame !== null) cancelAnimationFrame(clockFrame);
      clockFrame = null;
      clock.value = 0;
      return;
    }
    clock.max = duration;
    if (clockFrame === null) drawClock();
  }

  function render(state) {
    const { phase, layerCount, maxLayers, duration, error, playing, busy, supported } = state;
    syncClock(playing, duration);
    const full = layerCount >= maxLayers;
    root.dataset.phase = phase;
    root.dataset.layers = String(layerCount);
    root.dataset.playing = String(playing);
    device.disabled = busy || saving;
    effect.disabled = saving;
    effect.value = state.effect;
    record.disabled = saving || !supported || phase === 'finishing' || phase === 'starting' || (full && !busy);
    record.textContent = phase === 'requesting' ? 'Cancel request' : phase === 'recording' ? 'Finish & loop' :
      phase === 'finishing' ? 'Finishing…' : full ? 'All layers recorded' : layerCount ? 'Overdub' : 'Record phrase';
    button('play').disabled = !layerCount || busy;
    button('play').textContent = playing ? 'Stop loop' : 'Play loop';
    button('keep').disabled = !layerCount || busy || saving || savedRevision === revision;
    button('undo').disabled = !layerCount || busy || saving;
    button('clear').disabled = !layerCount || busy || saving;
    button('clear').textContent = clearRequested ? 'Confirm clear' : 'Clear';
    root.querySelectorAll('.voice-loop__score i').forEach((bar, i) => {
      bar.dataset.state = i < layerCount ? 'filled' : i === layerCount && state.recording ? 'recording' : 'empty';
    });
    let text = layerCount ? (playing ? 'Looping' : 'Stopped') : 'Ready';
    if (!supported) text = 'Microphone loops need AudioWorklet on HTTPS or localhost';
    if (phase === 'requesting') text = 'Waiting for microphone access…';
    if (phase === 'recording') text = (layerCount ? 'Recording overdub' : 'Recording') + ' · ' + (state.inputLabel || device.selectedOptions[0]?.text || 'Microphone');
    if (phase === 'finishing') text = 'Finishing layer…';
    const length = duration ? duration.toFixed(2) + ' s' : 'up to ' + config.maxDuration + ' s';
    status.textContent = [saving ? 'Saving loop…' : error || notice || text, length, layerCount + ' / ' + maxLayers + ' layers'].join(' · ');
    openers.forEach(el => {
      el.textContent = state.recording ? 'Voice loop · REC' : playing ? 'Voice loop · ' + layerCount + ' playing' : 'Voice loop';
      el.setAttribute('aria-expanded', String(!root.hidden));
    });
  }

  function open(source) {
    if (source) opener = source;
    root.hidden = false;
    onVisibilityChange();
    syncDevices();
    render(engine.getState());
    button('close').focus({ preventScroll: true });
    void refreshDevices();
  }

  function close() {
    if (engine.getState().busy) engine.stop();
    root.hidden = true;
    onVisibilityChange();
    clearRequested = false;
    render(engine.getState());
    opener?.focus({ preventScroll: true });
    // A direct URL has no opener; an old opener can also be hidden after navigation.
    if (root.contains(document.activeElement)) {
      const fallback = [...document.querySelectorAll('[data-home-open]')].find(element => element.getClientRects().length);
      fallback?.focus({ preventScroll: true });
      if (root.contains(document.activeElement)) document.activeElement?.blur();
    }
  }
  openers.forEach(el => el.addEventListener('click', () => open(el)));
  button('close').addEventListener('click', close);
  device.addEventListener('change', () => {
    micSelect.value = device.value;
    micSelect.dispatchEvent(new Event('change', { bubbles: true }));
  });
  effect.addEventListener('change', () => engine.setEffect(effect.value));

  function toggleRecord() {
    const { busy } = engine.getState();
    if (busy) void engine.finishRecording();
    else void engine.startRecording(device.value);
  }
  record.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || record.disabled) return;
    press = { id: event.pointerId, time: performance.now(), started: !engine.getState().busy };
    record.setPointerCapture(event.pointerId);
    toggleRecord();
  });
  record.addEventListener('pointerup', event => {
    if (press?.id !== event.pointerId) return;
    if (press.started && performance.now() - press.time >= config.holdMs && engine.getState().busy) void engine.finishRecording();
    press = null;
  });
  function cancelPress(event) {
    if (press?.id !== event.pointerId) return;
    if (press.started && engine.getState().busy) engine.stop();
    press = null;
  }
  record.addEventListener('pointercancel', cancelPress);
  record.addEventListener('lostpointercapture', cancelPress);
  record.addEventListener('click', event => { if (event.detail === 0) toggleRecord(); });
  button('play').addEventListener('click', () => { if (engine.getState().playing) engine.stop(); else void engine.play(); });
  button('undo').addEventListener('click', () => engine.undo());
  button('clear').addEventListener('click', () => {
    if (clearRequested) { engine.clear(); return; }
    clearRequested = true;
    notice = 'Clear all layers from this loop?';
    render(engine.getState());
  });
  button('keep').addEventListener('click', async () => {
    if (saving || engine.getState().busy) return;
    const state = engine.getState();
    const version = revision;
    saving = true;
    render(state);
    try {
      const wav = await engine.exportLoop();
      if (!wav) throw new Error('Empty loop');
      await saveLoop(wav, state);
      savedRevision = version;
      notice = 'Saved to My Sound';
    } catch (error) {
      notice = error.message || 'Could not save this loop';
    } finally {
      saving = false;
      render(engine.getState());
    }
  });
  root.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.key.toLowerCase() === 'x') return;
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    event.stopPropagation();
  });
  render(engine.getState());
  return {
    get playbackPhase() { return engine.getState().phase; },
    stopPlayback() {
      const phase = engine.getState().phase;
      if (phase === 'playing' || phase === 'starting') engine.stop();
    },
    open, syncDevices, readPlaybackSignal: engine.readPlaybackSignal, panic: engine.panic, destroy: engine.destroy,
    hideForNavigation() {
      if (root.hidden) return;
      root.hidden = true;
      onVisibilityChange();
      render(engine.getState());
    },
    get busy() { return saving || engine.getState().busy; },
    get hasUnsaved() { return engine.getState().layerCount > 0 && savedRevision !== revision; },
  };
}
