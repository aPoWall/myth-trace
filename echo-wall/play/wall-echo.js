// MythTrace · Стена – Эхо.
// The wall keeps a short tape of room sound and silhouettes. Some time later it repeats a loud
// moment through the speakers, with three degrees of randomisation, and the past body reappears.
// The echo is finite: while an echo sounds, the tape records silence, so echoes never re-echo.
import { CONFIG, clamp } from './wall-config.js';

const E = CONFIG.echo;
const rand = (a, b) => a + Math.random() * (b - a);
const pick = list => list[Math.floor(Math.random() * list.length)];
const MODES = ['off', 'auto', 'on'];

export function createEcho() {
  const s = { mode: E.defaultMode, degree: 1, open: false, periodEnd: 0, nextAt: 0, voices: 0, volume: E.volume,
    replay: null, attached: false, lastFrom: 0, error: '' };
  let ctx = null, tap = null, sink = null, master = null, ring = null, sr = 48000, written = 0, taintUntil = 0;
  let loud = [], masks = [], energyAvg = .002, sources = [], timers = [];

  const tapeNow = () => written / sr;

  async function attach(context, source) {
    detach();
    try {
      ctx = context; sr = ctx.sampleRate; ring = new Float32Array(Math.ceil(sr * E.bufferSec)); written = 0;
      await ctx.audioWorklet.addModule('./wall-echo-tap.js');
      tap = new AudioWorkletNode(ctx, 'wall-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      sink = ctx.createGain(); sink.gain.value = 0;
      source.connect(tap); tap.connect(sink); sink.connect(ctx.destination);
      master = ctx.createGain(); master.gain.value = s.volume; master.connect(ctx.destination);
      tap.port.onmessage = ({ data }) => {
        const tainted = s.voices > 0 || ctx.currentTime < taintUntil;
        let e = 0;
        for (let i = 0; i < data.length; i++) { const v = tainted ? 0 : data[i]; ring[(written + i) % ring.length] = v; e += v * v; }
        e = Math.sqrt(e / data.length);
        const t = written / sr; written += data.length;
        if (!tainted) noteEnergy(t, e);
      };
      s.attached = true; s.error = '';
      reschedule(performance.now());
    } catch (e) { s.error = e.message; detach(); }
  }

  function noteEnergy(t, e) {
    energyAvg += (e - energyAvg) * .02;
    if (e > Math.max(E.loudMin, energyAvg * E.loudRatio) && (!loud.length || t - loud[loud.length - 1] > E.loudSpacingSec)) loud.push(t);
    while (loud.length && t - loud[0] > E.bufferSec) loud.shift();
  }

  function noteMask(mask) {
    if (!s.attached || !mask || s.voices > 0) return;
    masks.push({ t: tapeNow(), w: mask.width, h: mask.height, bytes: mask.bytes.slice(0) });
    while (masks.length && tapeNow() - masks[0].t > E.bufferSec) masks.shift();
  }

  function detach() {
    for (const n of sources) { try { n.stop(); } catch {} }
    for (const id of timers) clearTimeout(id);
    sources = []; timers = [];
    try { master?.disconnect(); tap?.disconnect(); sink?.disconnect(); } catch {}
    if (tap) tap.port.onmessage = null;
    ctx = tap = sink = master = ring = null; written = 0; loud = []; masks = [];
    Object.assign(s, { attached: false, voices: 0, replay: null, open: false });
  }

  function reschedule(now) {
    s.open = s.mode === 'on';
    s.periodEnd = now + (s.mode === 'auto' ? rand(6, 10) : rand(...E.offSec)) * 1000;
    s.nextAt = now + rand(1.5, 3.5) * 1000;
  }

  function setMode(mode, now = performance.now()) { s.mode = mode; reschedule(now); if (mode === 'auto') { s.open = true; s.degree = weighted(); s.periodEnd = now + rand(...E.onSec) * 1000; } }
  function cycleMode(now) { setMode(MODES[(MODES.indexOf(s.mode) + 1) % MODES.length], now); }
  function setDegree(i) { s.degree = Math.max(0, Math.min(E.degrees.length - 1, i | 0)); }
  function cycleDegree() { s.degree = (s.degree + 1) % E.degrees.length; s.nextAt = Math.min(s.nextAt, performance.now() + 1200); }
  function setVolume(v) { s.volume = clamp(v, 0, 1.2); if (master) master.gain.setTargetAtTime(s.volume, ctx.currentTime, .05); }
  function weighted() { let r = Math.random(), i = 0; for (; i < E.degreeWeights.length - 1; i++) { r -= E.degreeWeights[i]; if (r < 0) break; } return i; }

  function update(now) {
    if (!s.attached || s.mode === 'off') { s.open = false; return; }
    if (s.mode === 'auto' && now > s.periodEnd) {
      s.open = !s.open;
      s.periodEnd = now + rand(...(s.open ? E.onSec : E.offSec)) * 1000;
      if (s.open) { s.degree = weighted(); s.nextAt = now + rand(1.5, 4) * 1000; }
    }
    if (s.mode === 'on') s.open = true;
    if (s.open && s.voices === 0 && now >= s.nextAt) {
      const D = E.degrees[s.degree];
      s.nextAt = now + (play() ? rand(...D.gap) * 1000 : 1200);
    }
  }

  // ── sound
  function segment(from, dur) {
    const n = Math.floor(dur * sr), start = Math.floor(from * sr), buf = ctx.createBuffer(1, n, sr), out = buf.getChannelData(0);
    for (let i = 0; i < n; i++) out[i] = ring[(start + i) % ring.length];
    const f = Math.min(n >> 2, Math.floor(sr * .02));     // 20 ms edges, no clicks
    for (let i = 0; i < f; i++) { const g = i / f; out[i] *= g; out[n - 1 - i] *= g; }
    return buf;
  }
  function reversed(buf) {
    const r = ctx.createBuffer(1, buf.length, sr), a = buf.getChannelData(0), b = r.getChannelData(0);
    for (let i = 0; i < a.length; i++) b[i] = a[a.length - 1 - i];
    return r;
  }
  function tail(input, time, fb, t0) {
    const d = ctx.createDelay(2), g = ctx.createGain(), lp = ctx.createBiquadFilter();
    d.delayTime.value = time; g.gain.value = fb; lp.type = 'lowpass'; lp.frequency.value = 2400;
    input.connect(d); d.connect(lp); lp.connect(g); g.connect(d); lp.connect(master);
    timers.push(setTimeout(() => { try { input.disconnect(); d.disconnect(); g.disconnect(); lp.disconnect(); } catch {} }, (t0 + E.tailSec + 4) * 1000));
  }

  function play() {
    const D = E.degrees[s.degree], now = tapeNow();
    const options = loud.filter(t => now - t >= D.back[0] && now - t <= D.back[1] && now - t <= E.bufferSec - 4);
    if (!options.length) return false;
    const at = pick(options), dur = Math.min(rand(...D.dur), now - at - .05);
    if (dur < .6) return false;
    const from = Math.max(0, at - .12), buf = segment(from, dur), t0 = ctx.currentTime + .05;
    const bus = ctx.createGain(); bus.gain.value = 1; bus.connect(master);
    let total = dur, reverse = false, shift = [0, 0], scale = 1;

    if (s.degree === 0) {                    // Отражение: as heard, softened, a short tail
      const src = ctx.createBufferSource(), lp = ctx.createBiquadFilter();
      src.buffer = buf; lp.type = 'lowpass'; lp.frequency.value = rand(3200, 6500);
      src.connect(lp); lp.connect(bus); src.start(t0); sources.push(src);
      tail(lp, rand(.28, .55), .32, dur);
    } else if (s.degree === 1) {             // Дрейф: shifted pitch, moving band, side, sometimes backwards
      const semi = pick(D.semitones), rate = Math.pow(2, semi / 12);
      reverse = Math.random() < D.reverseChance;
      const src = ctx.createBufferSource(), bp = ctx.createBiquadFilter(), pan = ctx.createStereoPanner();
      src.buffer = reverse ? reversed(buf) : buf; src.playbackRate.value = rate;
      total = dur / rate;
      bp.type = 'bandpass'; bp.Q.value = rand(.6, 1.4);
      bp.frequency.setValueAtTime(rand(350, 1400), t0); bp.frequency.exponentialRampToValueAtTime(rand(900, 4200), t0 + total);
      pan.pan.setValueAtTime(rand(-.8, .8), t0); pan.pan.linearRampToValueAtTime(rand(-.8, .8), t0 + total);
      src.connect(bp); bp.connect(pan); pan.connect(bus); src.start(t0); sources.push(src);
      tail(pan, rand(.45, 1.1), .45, total);
      shift = [rand(-.09, .09), rand(-.05, .05)]; scale = rand(.88, 1.14);
    } else {                                 // Распад: grains scattered in time, pitch and space
      const rev = reversed(buf), span = dur * rand(1.3, 2.2), n = Math.round(rand(...D.grains));
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 180; hp.connect(bus);
      for (let i = 0; i < n; i++) {
        const src = ctx.createBufferSource(), g = ctx.createGain(), pan = ctx.createStereoPanner();
        const back = Math.random() < D.reverseChance, len = rand(.05, .26), off = rand(0, Math.max(.01, dur - len));
        const when = t0 + (i / n) * span + rand(-.04, .04), rate = Math.pow(2, pick(D.semitones) / 12);
        src.buffer = back ? rev : buf; src.playbackRate.value = rate;
        g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(rand(.35, .8), when + len * .3); g.gain.linearRampToValueAtTime(0, when + len / rate);
        pan.pan.value = rand(-1, 1);
        src.connect(g); g.connect(pan); pan.connect(hp); src.start(Math.max(t0, when), off, len); sources.push(src);
      }
      tail(hp, rand(.18, .4), .3, span);
      total = span; scale = 1;
    }
    s.voices++; s.lastFrom = now - at;
    const end = total + E.tailSec;
    taintUntil = Math.max(taintUntil, ctx.currentTime + end + .2);
    s.replay = { start: performance.now() + 50, total: total * 1000, from, dur, reverse, degree: s.degree, shift, scale };
    timers.push(setTimeout(() => { s.voices = Math.max(0, s.voices - 1); if (sources.length > 240) sources = sources.slice(-120); }, end * 1000));
    timers.push(setTimeout(() => { if (s.replay && performance.now() - s.replay.start > s.replay.total) s.replay = null; }, total * 1000 + 600));
    return true;
  }

  // ── picture: the silhouette of the echoed moment, time-aligned with its sound
  function visual(now) {
    const r = s.replay;
    if (!r || !masks.length) return null;
    const p = (now - r.start) / r.total;
    if (p < 0 || p > 1.15) return null;
    let k = clamp(p);
    if (r.reverse) k = 1 - k;
    if (r.degree === 2) k = (k * 3.7 + Math.sin(now * .013) * .3 + 1) % 1;   // grains jump through the phrase
    const want = r.from + k * r.dur;
    let best = masks[0];
    for (const m of masks) if (Math.abs(m.t - want) < Math.abs(best.t - want)) best = m;
    const env = Math.sin(Math.PI * clamp(p / 1.15));
    const jitter = r.degree === 2 ? [rand(-.03, .03), rand(-.02, .02)] : [0, 0];
    return { mask: best, amount: env, shift: [r.shift[0] + jitter[0], r.shift[1] + jitter[1]], scale: r.scale, degree: r.degree };
  }

  const label = () => s.mode === 'off' ? 'выкл' : `${s.mode === 'auto' ? 'авто' : 'всегда'} · ${s.open ? E.degrees[s.degree].name : 'тишина'}${s.voices ? ' · звучит' : ''}`;
  return { state: s, attach, detach, update, noteMask, visual, cycleMode, setMode, setDegree, cycleDegree, setVolume, label };
}
