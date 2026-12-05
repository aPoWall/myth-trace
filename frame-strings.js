import { performerActive } from './performer-source.js';
import { createBeaconStringsField } from './beacon-strings-field.js?v=portable-strings-20261205.1';
import { createBeaconStringsAudio } from './beacon-strings-audio.js';

const layoutKey = 'mythtrace.frame-strings.layout.v1';
const pitchClasses = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

// A separate, quiet instrument. It shares the stage audio destination but never
// starts the orchestra, air or particles layers.
export function createFrameStrings({ session, storage, onNote = () => {}, onSound = () => {}, onStatus = () => {}, onHistory = () => {} }) {
  let enabled = false, drawing = false, pointerId = null, box = null, width = 1, height = 1;
  let lastHit = null;
  let support = false, supportGeneration = 0, supportVoice = null;
  const audio = createBeaconStringsAudio({ session, getMix: () => ({ hands: enabled ? .1 : 0, air: 0, particles: 0 }) });
  const field = createBeaconStringsField({
    onPluck(hit) {
      if (!enabled) return;
      const note = pitchClasses[hit.midi % 12] + (Math.floor(hit.midi / 12) - 1);
      lastHit = { x: hit.x, y: hit.y, note, midi: hit.midi, velocity: hit.velocity, at: performance.now() };
      onNote(hit, note);
      const point = box && { x: box.x + hit.x * box.w, y: box.y + hit.y * box.h };
      void audio.pluck(hit).then(played => {
        if (played && enabled && point) onSound(hit, note, point);
      });
    },
    onChange(layout, state) {
      onHistory(state, enabled);
      if (storage) {
        try {
          storage.setItem(layoutKey, JSON.stringify(layout));
          return;
        } catch { /* Continue playing the current layout in memory. */ }
      }
      onStatus('Frame Strings · layout available in this tab only');
    },
  });
  let savedLayout;
  try { savedLayout = JSON.parse(storage?.getItem(layoutKey) ?? 'null'); } catch {}
  if (savedLayout) field.restore(savedLayout);
  const inside = p => box && p.x >= box.x && p.x <= box.x + box.w && p.y >= box.y && p.y <= box.y + box.h;
  const local = p => ({ x: (p.x - box.x) / box.w, y: (p.y - box.y) / box.h });
  function setEnabled(value) {
    enabled = Boolean(value);
    if (!enabled) lastHit = null;
    if (!enabled) { pointerId = null; drawing = false; field.resetInput(); field.setTool('play'); audio.stop(); onStatus('Frame Strings off'); }
    else { onStatus('Frame Strings on · touch or cross a string'); void session.getOutputDestination().catch(() => { if (enabled) onStatus('Frame Strings · audio unavailable'); }); }
    onHistory(field.getState(), enabled);
    return enabled;
  }
  function setSupport(value) {
    const next = Boolean(value);
    if (support === next) return support;
    support = next;
    const generation = ++supportGeneration;
    if (!support) {
      const voice = supportVoice; supportVoice = null;
      if (voice) {
        const now = voice.gain.context.currentTime;
        const param = voice.gain.gain;
        if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(now);
        else {
          param.cancelScheduledValues(now);
          param.setValueAtTime(.016 * Math.min(1, Math.max(0, (now - voice.startedAt) / .3)), now);
        }
        param.setTargetAtTime(0, now, .12);
        for (const oscillator of voice.oscillators) oscillator.stop(now + .6);
      }
      return false;
    }
    void session.getOutputDestination().then(output => {
      if (!support || generation !== supportGeneration) return;
      const context = output.context, gain = context.createGain(), now = context.currentTime;
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(.016, now + .3);
      gain.connect(output);
      const oscillators = [130.81278265, 195.99771799].map(frequency => {
        const oscillator = context.createOscillator(); oscillator.type = 'sine'; oscillator.frequency.value = frequency;
        oscillator.connect(gain); oscillator.start(now); return oscillator;
      });
      oscillators[0].onended = () => { for (const oscillator of oscillators) oscillator.disconnect(); gain.disconnect(); };
      supportVoice = { gain, oscillators, startedAt: now };
    }).catch(() => { if (support && generation === supportGeneration) { support = false; onStatus('Frame support · audio unavailable'); } });
    return true;
  }
  function stopAll() { setEnabled(false); setSupport(false); }
  function setDrawing(value) { lastHit = null; drawing = Boolean(value); field.resetInput(); pointerId = null; field.setTool(drawing ? 'draw' : 'play'); return drawing; }
  function update(frame, tracking, time, stageWidth, stageHeight) {
    box = frame?.confirmed && frame.bbox?.w > 0 && frame.bbox?.h > 0 ? frame.bbox : null;
    width = stageWidth; height = stageHeight;
    if (!enabled || !box) { lastHit = null; field.resetInput(); return; }
    field.resize(box.w * width, box.h * height);
    const hands = performerActive(tracking) ? tracking.hands || [] : [];
    field.updateHands(hands.map(hand => ({ ...hand, landmarks: hand.landmarks.map(point => point ? { ...point, ...local(point) } : point) })), time);
  }
  function pointer(phase, event, position) {
    if (phase === 'cancel') {
      if (pointerId !== event.pointerId) return false;
      pointerId = null; field.pointerCancel(event.pointerId); return true;
    }
    if (!enabled || !box || !event.isPrimary) return false;
    const point = { ...local(position), id: event.pointerId };
    if (phase === 'down') {
      if (!inside(position) || !field.pointerDown(point, event.timeStamp)) return false;
      pointerId = event.pointerId; return true;
    }
    if (pointerId !== event.pointerId) return false;
    if (phase === 'move') field.pointerMove(point, event.timeStamp);
    if (phase === 'up') { pointerId = null; field.pointerUp(point, event.timeStamp); }
    return true;
  }
  function draw(ctx, time) {
    if (!enabled || !box) return;
    ctx.save(); ctx.beginPath(); ctx.rect(box.x * width, box.y * height, box.w * width, box.h * height); ctx.clip();
    ctx.translate(box.x * width, box.y * height);
    field.draw(ctx, time);
    if (lastHit && time - lastHit.at < 950) {
      const x = Math.max(2, Math.min(box.w * width - 34, lastHit.x * box.w * width + 8));
      const y = Math.max(14, Math.min(box.h * height - 3, lastHit.y * box.h * height - 8));
      ctx.globalAlpha *= Math.min(1, (950 - (time - lastHit.at)) / 250);
      ctx.fillStyle = '#14191f';
      ctx.fillRect(x, y - 13, 30, 17);
      ctx.fillStyle = '#f2d9a7';
      ctx.font = '12px Menlo, monospace';
      ctx.fillText(lastHit.note, x + 3, y);
    }
    ctx.restore();
  }
  function rippleAt(time, level) {
    if (!enabled || drawing || !box || !lastHit || !level || time - lastHit.at >= 620) return null;
    lastHit.level = level;
    return lastHit;
  }
  function prepareLayout(snapshot) {
    const applyLayout = field.prepareLayout(snapshot);
    return () => {
      pointerId = null;
      lastHit = null;
      applyLayout();
    };
  }
  return { releaseHands: time => field.updateHands([], time), exportLayout: field.exportLayout, prepareLayout, rippleAt, setEnabled, setSupport, stopAll, setDrawing, update, pointer, draw,
    undo: () => enabled && field.undo(), redo: () => enabled && field.redo(), get canAccompany() { return enabled && !!box && !drawing; }, get support() { return support; }, get enabled() { return enabled; }, get drawing() { return drawing; } };
}
