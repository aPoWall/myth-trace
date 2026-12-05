// Short musical phrases on the same output bus used by the local take recorder.
const scores = {
  portrait: { title: 'Portrait halo', bpm: 48, notes: [55, 62, 65, 62], beats: [0, 3], color: '#b2cfe1', wave: 'sine' },
  veil: { title: 'Grain veil', bpm: 54, notes: [50, 57, 60, 64], beats: [0, 2], color: '#d8b484', wave: 'triangle' },
  train: { title: 'Night train', bpm: 64, notes: [43, 50, 55, 57], beats: [0, 2, 3], color: '#b9adc9', wave: 'sine' },
};
const clamp = (x, min, max) => Math.min(max, Math.max(min, x));

export function bindBeaconScore({ panel, toggle, session, storage, announce }) {
  const choose = panel.querySelector('select');
  const tempo = panel.querySelector('[data-score-tempo]');
  const level = panel.querySelector('[data-score-level]');
  const status = panel.querySelector('[data-beacon-score-status]');
  const transport = panel.querySelector('[data-score-start]');
  const storageKey = 'mythtrace.beacon.score.v1';
  let preferences = {};
  try { preferences = JSON.parse(storage.getItem(storageKey)) || {}; } catch {}
  if (Object.hasOwn(scores, preferences.template)) choose.value = preferences.template;
  tempo.value = Number.isFinite(preferences.bpm) ? clamp(preferences.bpm, 36, 90) : scores[choose.value].bpm;
  if (Number.isFinite(preferences.level)) level.value = clamp(preferences.level, 0, 100);
  let generation = 0, bus = null, starting = false, beat = 0, next = 0, last = null, motion = 0;
  let source = '', lastPointer = null, pointerUntil = 0, glowAt = -Infinity, glowPoint = null;
  const voices = new Set();

  function save() {
    try { storage.setItem(storageKey, JSON.stringify({template:choose.value, bpm:+tempo.value, level:+level.value})); } catch {}
  }
  function report(message) {
    if (status.textContent !== message) announce('Light agent · ' + message);
    status.textContent = message;
    for (const button of [toggle, transport]) {
      button.setAttribute('aria-pressed', String(Boolean(bus || starting)));
      button.textContent = bus || starting ? 'Stop light agent' : 'Start light agent';
    }
  }
  function stop() {
    generation++;
    const old = bus;
    bus = null;
    starting = false;
    if (old) {
      const now = old.context.currentTime;
      old.gain.cancelScheduledValues(now);
      old.gain.setTargetAtTime(0, now, .012);
      for (const voice of voices) voice.stop(now + .06);
      setTimeout(() => old.disconnect(), 90);
    }
    voices.clear();
    last = lastPointer = glowPoint = null;
    motion = pointerUntil = 0;
    source = '';
    report('Off');
  }
  async function start() {
    if (starting || bus) return stop();
    const ticket = ++generation;
    starting = true;
    report('Starting sound…');
    try {
      const out = await session.getOutputDestination();
      if (ticket !== generation) return;
      bus = out.context.createGain();
      bus.gain.value = document.hidden ? 0 : +level.value / 100;
      bus.connect(out);
      beat = next = 0;
      starting = false;
      report(document.hidden ? 'Waiting for visible stage' : 'Listening for movement');
    } catch {
      if (ticket === generation) { stop(); report('Sound unavailable · press Start to retry'); }
    }
  }
  function note(midi, strength, score) {
    const ctx = bus.context, now = ctx.currentTime;
    const osc = ctx.createOscillator(), envelope = ctx.createGain();
    osc.type = score.wave;
    osc.frequency.value = 440 * 2 ** ((midi - 69) / 12);
    envelope.gain.setValueAtTime(0, now);
    envelope.gain.linearRampToValueAtTime(.08 * strength, now + .09);
    envelope.gain.exponentialRampToValueAtTime(.0001, now + 1.15);
    osc.connect(envelope).connect(bus);
    voices.add(osc);
    osc.onended = () => { voices.delete(osc); osc.disconnect(); envelope.disconnect(); };
    osc.start(now); osc.stop(now + 1.2);
  }
  function update(ctx, time, tracking, pointer, width, height) {
    if (!bus || document.hidden) return;
    if (lastPointer && Math.hypot(pointer.x-lastPointer.x,pointer.y-lastPointer.y) > .002) pointerUntil = time + 1200;
    lastPointer = { x:pointer.x, y:pointer.y };
    const mode = choose.value, score = scores[mode];
    const hand = tracking.hands?.find(h => !h.stale)?.palm;
    const face = tracking.faces?.find(f => !f.stale)?.center, body = tracking.poses?.find(p => !p.stale)?.center;
    const livePointer = pointer.down || time < pointerUntil;
    const point = livePointer ? pointer : mode === 'portrait' ? face || hand || body : hand || body || face;
    const input = !point ? 'rest' : livePointer ? 'pointer' : point === hand ? 'hand' : point === face ? 'face' : 'body';
    if (point && last && source === input) motion += Math.hypot(point.x-last.x,point.y-last.y);
    last = point ? { x:point.x, y:point.y } : null;
    source = input;
    if (time >= next) {
      const moving = motion > .045;
      if ((point || mode === 'train') && (score.beats.includes(beat % 4) || (moving && beat % 4 === 1))) {
        const degree = (Math.floor(beat / 4) + (moving ? 1 : 0) + (point && point.y < .38 ? 2 : 0)) % score.notes.length;
        note(score.notes[degree], moving ? .85 : .55, score);
        glowPoint = point ? { x:point.x, y:point.y } : { x:.25 + .16 * (beat % 4), y:.58 };
        glowAt = time;
      }
      const description = score.title + ' · ' + input + (point ? moving ? ' moving' : ' held' : '') + ' · ' + tempo.value + ' BPM';
      if (description !== status.textContent) report(description);
      beat++; motion = 0; next = time + 60000 / Number(tempo.value);
    }
    const age = (time - glowAt) / 1250;
    if (!glowPoint || age >= 1) return;
    ctx.save(); ctx.translate(glowPoint.x*width, glowPoint.y*height);
    ctx.strokeStyle = score.color; ctx.lineWidth = 1.4; ctx.globalAlpha = .68 * (1-age);
    const radius = Math.min(width,height) * (.03 + age * .11);
    for (let i=1; i<=3; i++) {
      ctx.beginPath();
      if (mode === 'train') { ctx.moveTo(-radius, i*4); ctx.lineTo(radius, i*4); }
      else ctx.ellipse(0,0,radius*i/3,radius*i/(mode === 'veil' ? 8 : 3),-.22,0,Math.PI*2);
      ctx.stroke();
    }
    ctx.restore();
  }
  choose.onchange = () => { tempo.value = scores[choose.value].bpm; beat = next = 0; save(); };
  tempo.oninput = () => { panel.querySelector('[data-bpm-value]').textContent = tempo.value; save(); };
  choose.addEventListener('change', () => { panel.querySelector('[data-bpm-value]').textContent = tempo.value; });
  panel.querySelector('[data-bpm-value]').textContent = tempo.value;
  level.oninput = () => { if (bus && !document.hidden) bus.gain.setTargetAtTime(+level.value/100,bus.context.currentTime,.04); save(); };
  toggle.onclick = transport.onclick = start;
  document.addEventListener('visibilitychange', () => {
    if (!bus) return;
    // Keep an explicitly started score armed across a tab switch. Drop old gestures
    // and begin at the next visible frame, without replaying missed beats.
    const now = bus.context.currentTime;
    bus.gain.cancelScheduledValues(now);
    bus.gain.setTargetAtTime(document.hidden ? 0 : +level.value / 100, now, .025);
    if (document.hidden) {
      for (const voice of voices) voice.stop(now + .06);
      voices.clear();
    }
    last = lastPointer = glowPoint = null;
    source = '';
    pointerUntil = motion = next = 0;
    report(document.hidden ? 'Waiting for visible stage' : 'Listening for movement');
  });
  window.addEventListener('pagehide', stop);
  report('Off');
  return { update, stop, active: () => Boolean(bus || starting) };
}
