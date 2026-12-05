import { performerActive } from './performer-source.js';
import { createPortraitMouth } from './portrait-mouth.js?v=portrait-loop-20261205.1';
import { createBodyTide } from './body-tide.js?v=body-tide-20261205.1';
import { CONFIG } from './config.js';

// Short musical phrases on the same output bus used by the local take recorder.
const scores = {
  pigment: { title: 'Pigment duet', bpm: 54, color: '#b8bbc8', wave: 'sine', attack: .08, decay: .95 },
  portrait: { title: 'Portrait halo', bpm: 48, notes: [55, 62, 65, 62], beats: [0, 3], answer: { rising: 74, falling: 62, sweeping: 69 }, color: '#b2cfe1', wave: 'sine' },
  veil: { title: 'Grain veil', bpm: 54, notes: [50, 57, 60, 64], beats: [0, 2], answer: { rising: 76, falling: 64, sweeping: 69 }, color: '#d8b484', wave: 'triangle' },
  tide: { title: 'Low tide', bpm: 52, color: '#a5c4bc', wave: 'sine', attack: .16, decay: 1.65 },
  platform: { title: 'Last platform', bpm: 56, color: '#b5c5b7', wave: 'sine', attack: .18, decay: 1.55,
    phrases: { sweeping: [62, 57], rising: [67, 62], falling: [62, 55] } },
  train: { title: 'Night train', bpm: 64, notes: [43, 50, 55, 57], beats: [0, 2, 3], answer: { rising: 67, falling: 55, sweeping: 62 }, color: '#b9adc9', wave: 'sine' },
};
const clamp = (x, min, max) => Math.min(max, Math.max(min, x));

// Keep only the origin and furthest excursion. A stationary tracker can
// accumulate a long zigzag path while staying inside a very small area.
export function createScoreGesture() {
  let origin = null;
  let identity = null;
  let lastTime = -Infinity;
  let dx = 0, dy = 0;

  function reset() {
    origin = null;
    identity = null;
    lastTime = -Infinity;
    dx = dy = 0;
  }
  function observe(point, id, time) {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      reset();
      return;
    }
    if (!origin || identity !== id || time - lastTime > 500) {
      origin = { x: point.x, y: point.y };
      identity = id;
      dx = dy = 0;
    }
    lastTime = time;
    const x = point.x - origin.x, y = point.y - origin.y;
    if (x*x + y*y > dx*dx + dy*dy) { dx = x; dy = y; }
  }
  function onBeat(point, threshold) {
    if (!origin || !point || Math.hypot(dx, dy) < threshold) return 'held';
    const direction = Math.abs(dx) > Math.abs(dy) ? 'sweeping' : dy < 0 ? 'rising' : 'falling';
    origin = { x: point.x, y: point.y };
    dx = dy = 0;
    return direction;
  }
  return { observe, onBeat, reset };
}

// A brief dropout between hand-model samples belongs to the same held sign.
export function createPigmentPhrase() {
  let held = null;
  let lastSeen = -Infinity;
  let lastOnset = -Infinity;
  function reset() { held = null; lastSeen = lastOnset = -Infinity; }
  function observe(hand, time) {
    if (time - lastSeen > 450) held = null;
    if (!hand?.measured || (!hand.openPalm && !hand.copperPinch)) return null;
    if (hand.openPalm && hand.copperPinch) {
      lastSeen = time;
      return null;
    }
    lastSeen = time;
    const sign = hand.openPalm ? 'open' : 'pinch';
    if (sign === held || time - lastOnset < 120) return null;
    held = sign;
    lastOnset = time;
    return sign;
  }
  return { observe, reset };
}

// The two gestures on DSCF4882 are about 320 ms apart. Give the open palm
// time to clear before answering, and discard a phrase that has gone stale.
export function createPigmentAnswer() {
  let pinchAt = null, openAt = null, lastSignAt = null, point = null;
  let lastUpdate = -Infinity, source = null;
  function reset() {
    pinchAt = openAt = lastSignAt = point = source = null;
    lastUpdate = -Infinity;
  }
  function phase() { return openAt !== null ? 'waiting for rest' : pinchAt !== null ? 'waiting for open palm' : 'listening'; }
  function update(hand, onset, palm, time, beatMs) {
    if (!hand || hand.playing === false || hand.input !== source || time - lastUpdate > 350) reset();
    if (!hand || hand.playing === false) return null;
    source = hand.input;
    lastUpdate = time;
    const activeSign = hand.measured && (hand.copperPinch || hand.openPalm);
    if (activeSign) lastSignAt = time;
    if (onset === 'pinch') {
      pinchAt = time;
      openAt = null;
      point = null;
    }
    if (pinchAt === null) return null;
    if (openAt === null) {
      if (time - pinchAt > 750) { reset(); return null; }
      if (onset === 'open') { openAt = time; point = palm && { x: palm.x, y: palm.y }; }
      return null;
    }
    const gapMs = time - openAt;
    if (gapMs > 1100 || (hand.measured && hand.copperPinch)) { reset(); return null; }
    if (activeSign || time - lastSignAt < 175 || gapMs < Math.min(650, beatMs / 2)) return null;
    const answer = { pairMs: Math.round(openAt - pinchAt), gapMs: Math.round(gapMs), point };
    reset();
    return answer;
  }
  return { update, reset, phase };
}

const pitchClasses = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
function pitchName(midi) {
  return pitchClasses[midi % 12] + (Math.floor(midi / 12) - 1);
}

export function bindBeaconScore({ panel, toggle, captureToggle, captureLabel, loopMixLabel, loopRoomToggle, setTransmissionLevel, session, storage, announce, stringIsActive, readGeometry, pigmentToggle, readPigment, readRoot }) {
  const choose = panel.querySelector('[data-score-template]');
  const geometryMode = panel.querySelector('[data-score-follow-geometry]');
  const geometryHint = panel.querySelector('[data-score-geometry-hint]');
  const voicings = {
    frost: { palette:'frost', harmony:'fifths' },
    trace: { palette:'trace', harmony:'solo' },
  };
  function gestureStyle() {
    if (geometryMode.value === 'live') return readGeometry();
    return voicings[geometryMode.value] || null;
  }
  const trainLead = panel.querySelector('[data-score-train-lead]');
  const trainRest = panel.querySelector('[data-score-train-rest]');
  const tideRoot = panel.querySelector('[data-score-tide-root]');
  const defaultTideRoot = 50;
  tideRoot.replaceChildren(...pitchClasses.map((_, index) => new Option(pitchName(48 + index), String(48 + index))));
  const validTideRoot = midi => Number.isInteger(midi) && midi >= 48 && midi <= 59;
  const tempo = panel.querySelector('[data-score-tempo]');
  const level = panel.querySelector('[data-score-level]');
  const status = panel.querySelector('[data-beacon-score-status]');
  const followStrings = panel.querySelector('[data-score-follow-strings]');
  const stringReply = panel.querySelector('[data-score-string-reply]');
  const travel = panel.querySelector('[data-score-travel]');
  const restBeats = panel.querySelector('[data-score-rest-beats]');
  const travelValue = panel.querySelector('[data-travel-value]');
  const pigmentReply = panel.querySelector('[data-score-pigment-reply]');
  const pigmentAnswer = createPigmentAnswer();
  const pigmentPhrase = createPigmentPhrase();
  function resetPigment() { pigmentPhrase.reset(); pigmentAnswer.reset(); }
  const gesture = createScoreGesture();
  const mouth = createPortraitMouth();
  const mouthVoice = panel.querySelector('[data-score-mouth-voice]');
  const voiceRoom = panel.querySelector('[data-score-voice-room]');
  let voiceCapture = false;
  let loopMix = 'idle';
  let radioActive = false;
  const transports = [toggle, panel.querySelector('[data-score-start]'), captureToggle].filter(Boolean);
  const storageKey = 'mythtrace.beacon.score.v1';
  let preferences = {};
  try { preferences = JSON.parse(storage.getItem(storageKey)) || {}; } catch {}
  pigmentReply.value = preferences.pigmentReply === 'phrase' ? 'phrase' : 'direct';
  if (Object.hasOwn(scores, preferences.template)) choose.value = preferences.template;
  tempo.value = Number.isFinite(preferences.bpm) ? clamp(preferences.bpm, 36, 90) : scores[choose.value].bpm;
  tideRoot.value = String(validTideRoot(preferences.tideRoot) ? preferences.tideRoot : defaultTideRoot);
  trainLead.value = preferences.trainLead === 'body' ? 'body' : 'auto';
  trainRest.value = ['wait', 'still'].includes(preferences.trainRest) ? preferences.trainRest : 'pulse';
  restBeats.value = preferences.restBeats === 2 ? '2' : '1';
  if (Number.isFinite(preferences.level)) level.value = clamp(preferences.level, 0, 100);
  if (Number.isFinite(preferences.travel)) travel.value = clamp(preferences.travel, 3, 20);
  travelValue.textContent = travel.value;
  followStrings.checked = preferences.followStrings !== false;
  stringReply.value = ['pair', 'anchor'].includes(preferences.stringReply) ? preferences.stringReply : 'last';
  showStringHint();
  voiceRoom.checked = preferences.voiceRoom !== false;
  mouthVoice.checked = preferences.mouthVoice !== false;
  mouth.setSoundEnabled(mouthVoice.checked);
  if ([...geometryMode.options].some(option => option.value === preferences.geometryMode)) {
    geometryMode.value = preferences.geometryMode;
  }
  let glowStyle = null;
  let pendingString = null;
  let previousString = null;
  let stringTail = null;
  let stringTrace = null;
  let rememberedPair = null;
  let platformPhrase = null;
  let glowDirection = 'held';
  let lastReply = null;
  let generation = 0, bus = null, starting = false, beat = 0, next = 0;
  let lastPointer = null, pointerUntil = 0, glowAt = -Infinity, glowPoint = null;
  let trainArmed = false, trainIdentity = null, trainStringUntil = 0;
  let heldTrainBeats = 0;
  function resetTrain() { trainArmed = false; trainIdentity = null; trainStringUntil = heldTrainBeats = 0; }
  const voices = new Set();
  let tideOutput = null;
  const tide = createBodyTide(() => {
    glowPoint = null;
    if (!tideOutput) return;
    const output = tideOutput;
    tideOutput = null;
    output.gain.setTargetAtTime(0, output.context.currentTime, .02);
    setTimeout(() => output.disconnect(), 120);
  });

  function showStringHint() {
    const hint = panel.querySelector('[data-score-string-hint]');
    stringReply.disabled = !followStrings.checked;
    hint.hidden = !followStrings.checked;
    if (stringReply.value === 'anchor') {
      hint.textContent = 'Play two strings within a beat, then pause for the echo. Repeat the same notes and rhythm within 24 beats for one soft bass note.';
      return;
    }
    hint.textContent = stringReply.value === 'pair'
      ? 'Cross two strings within one beat, then pause. Light travels between the plucks as Beacon echoes your rhythm one octave lower.'
      : 'Pause after a string note to hear it one octave lower.';
  }
  function showMovementHint() {
    trainLead.closest('label').hidden = trainRest.closest('label').hidden = choose.value !== 'train';
    mouthVoice.closest('label').hidden = choose.value !== 'portrait';
    tideRoot.closest('label').hidden = choose.value !== 'tide';
    restBeats.closest('label').hidden = choose.value !== 'platform';
    const hint = panel.querySelector('[data-score-movement-hint]');
    pigmentReply.closest('label').hidden = choose.value !== 'pigment';
    if (choose.value === 'pigment') {
      hint.textContent = pigmentReply.value === 'phrase'
        ? 'Pinch, then open your palm. Release the gesture for one soft reply in the gap.'
        : 'In Pigment, pinch for the root and open your palm for the fifth. Hold a sign to let it decay.';
    } else if (choose.value === 'tide') {
      const root = Number(tideRoot.value);
      hint.textContent = `Lower your body for ${pitchName(root)}, rise for ${pitchName(root + 7)}. Or press and drag vertically. Hold still for silence.`;
    } else if (choose.value === 'platform') {
      hint.textContent = 'Sweep, lift or lower, then pause. Two notes answer on successive beats.';
    } else if (choose.value === 'train') {
      const lead = trainLead.value === 'body'
        ? 'Move your torso to lead the train. Your hands can play the frame strings.'
        : 'Move up for a higher note, down for a lower one.';
      hint.textContent = trainRest.value === 'still' ? lead + ' Hold for two beats to let the pulse fade.' : lead;
    } else if (choose.value !== 'portrait') {
      hint.textContent = 'Move up for a higher note, down for a lower one.';
    } else if (!mouthVoice.checked) {
      hint.textContent = 'Open and close your mouth for light only. Move up or down for other notes.';
    } else if (voiceCapture) {
      hint.textContent = loopMix === 'recording' ? 'Voice Loop is recording. Your mouth controls light only.'
        : 'Waiting for the microphone. Your mouth controls light only.';
    } else {
      hint.textContent = 'With the camera on, close your mouth, then open it to hold A4. Close to release. Voice Loop recording pauses A4.';
    }
  }
  function showVoicing(reply) {
    if (reply?.palette) {
      const chord = [reply.note, reply.harmonyNote].filter(Boolean).join(' + ');
      geometryHint.textContent = 'Last gesture · ' + reply.palette + ' · ' + chord;
      return;
    }
    const hints = {
      score:'Gesture replies use the selected score.',
      live:'Gesture replies follow the current geometry palette and harmony.',
      frost:'Each gesture adds a quiet fifth and a second ring of light.',
      trace:'Each gesture plays one note with a warm trace.',
    };
    geometryHint.textContent = hints[geometryMode.value];
  }

  function getPreferences() {
    return {
      ...(choose.value === 'pigment' ? { pigmentReply: pigmentReply.value } : {}),
      template:choose.value, bpm:Number(tempo.value), trainRest:trainRest.value, trainLead:trainLead.value, level:Number(level.value),
      voiceRoom:voiceRoom.checked, tideRoot:Number(tideRoot.value), mouthVoice:mouthVoice.checked, restBeats:Number(restBeats.value), travel:Number(travel.value), followStrings:followStrings.checked, stringReply:stringReply.value, geometryMode:geometryMode.value,
    };
  }
  function labelVoiceMix() {
    if (!loopMixLabel) return;
    const gain = voiceGain();
    const sources = [bus && scores[choose.value].title, radioActive && 'Kosmodrom radio'].filter(Boolean);
    if (loopRoomToggle) {
      loopRoomToggle.checked = voiceRoom.checked;
      loopRoomToggle.closest('label').hidden = sources.length === 0;
    }
    loopMixLabel.hidden = sources.length === 0 || gain === 1;
    const label = loopMixLabel.hidden ? '' : sources.join(' + ') + ' · ' + (gain === .25 ? '−12' : '−6') + ' dB';
    if (loopMixLabel.textContent !== label) loopMixLabel.textContent = label;
  }
  function labelCaptureScore() {
    syncPigmentToggle();
    labelVoiceMix();
    if (captureLabel) captureLabel.textContent = scores[choose.value].title + ' · ' + tempo.value + ' BPM';
  }
  function save() {
    labelCaptureScore();
    try { storage.setItem(storageKey, JSON.stringify(getPreferences())); } catch {}
  }
  function restorePreferences(value) {
    const inRange = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
    if (value?.version !== 1 || typeof value.template !== 'string' || !Object.hasOwn(scores, value.template) ||
        ![...geometryMode.options].some(option => option.value === value.geometryMode) ||
        !inRange(value.bpm, 36, 90) || !inRange(value.level, 0, 100) || !inRange(value.travel, 3, 20) ||
        (Object.hasOwn(value, 'trainLead') && !['auto', 'body'].includes(value.trainLead)) ||
        (Object.hasOwn(value, 'pigmentReply') && !['direct', 'phrase'].includes(value.pigmentReply)) ||
        (Object.hasOwn(value, 'trainRest') && !['pulse','wait','still'].includes(value.trainRest)) ||
        (Object.hasOwn(value, 'tideRoot') && !validTideRoot(value.tideRoot)) ||
        (Object.hasOwn(value, 'restBeats') && !inRange(value.restBeats, 1, 2)) ||
        (Object.hasOwn(value, 'voiceRoom') && typeof value.voiceRoom !== 'boolean') ||
        (Object.hasOwn(value, 'mouthVoice') && typeof value.mouthVoice !== 'boolean') ||
        (Object.hasOwn(value, 'stringReply') && !['last','pair','anchor'].includes(value.stringReply)) ||
        typeof value.followStrings !== 'boolean') throw new Error('Invalid Beacon score settings');

    resetPigment();
    tide.reset();
    mouth.reset();
    resetTrain();
    choose.value = value.template;
    pigmentReply.value = value.pigmentReply ?? 'direct';
    tempo.value = value.bpm;
    level.value = value.level;
    voiceRoom.checked = value.voiceRoom !== false;
    travel.value = value.travel;
    tideRoot.value = String(value.tideRoot ?? defaultTideRoot);
    trainRest.value = value.trainRest ?? 'pulse';
    trainLead.value = value.trainLead ?? 'auto';
    restBeats.value = String(value.restBeats ?? 1);
    followStrings.checked = value.followStrings;
    stringReply.value = value.stringReply ?? 'last';
    showStringHint();
    resetStrings();
    mouthVoice.checked = value.mouthVoice !== false;
    mouth.setSoundEnabled(mouthVoice.checked && !voiceCapture);
    geometryMode.value = value.geometryMode;
    travelValue.textContent = travel.value;
    panel.querySelector('[data-bpm-value]').textContent = tempo.value;
    platformPhrase = pendingString = lastReply = glowPoint = glowStyle = null;
    showMovementHint();
    gesture.reset();
    lastPointer = null;
    pointerUntil = beat = next = 0;
    setMixLevel();
    showVoicing();
    save();
  }
  function syncPigmentToggle() {
    pigmentToggle?.setAttribute('aria-pressed', String(choose.value === 'pigment' && Boolean(bus || starting)));
  }
  function report(message) {
    if (status.textContent !== message) announce('Light agent · ' + message);
    status.textContent = message;
    const active = Boolean(bus || starting);
    syncPigmentToggle();
    const label = active ? 'Stop Beacon' : 'Start Beacon';
    for (const button of transports) {
      if (button.textContent !== label) button.textContent = label;
      if (button.getAttribute('aria-pressed') !== String(active)) button.setAttribute('aria-pressed', String(active));
    }
  }
  function voiceGain() {
    if (!voiceRoom.checked) return 1;
    if (loopMix === 'recording') return .25;
    return loopMix === 'playing' ? .5 : 1;
  }
  function mixTarget() {
    const volume = document.hidden ? 0 : Number(level.value) / 100;
    return volume * Math.min(voiceGain(), pendingString ? .18 : 1);
  }
  function setMixLevel(smoothing = .025) {
    setTransmissionLevel?.(voiceGain());
    labelVoiceMix();
    if (!bus) return;
    const gain = bus.gain, now = bus.context.currentTime;
    if (gain.cancelAndHoldAtTime) gain.cancelAndHoldAtTime(now);
    else gain.cancelScheduledValues(now);
    gain.setTargetAtTime(mixTarget(), now, smoothing);
  }
  function cancelStringTail() {
    stringTrace = null;
    if (!stringTail) return;
    if (bus.context.currentTime < stringTail.due) {
      stringTail.voice.disconnect();
      stringTail.voice.stop(bus.context.currentTime);
    }
    stringTail = null;
  }
  function resetStrings() {
    rememberedPair = null;
    cancelStringTail();
    forgetString();
  }
  function forgetString() {
    previousString = null;
    if (!pendingString) return;
    pendingString = null;
    setMixLevel();
  }
  function stringPlayed(hit, sourceNote, instrument, point) {
    if (!bus || document.hidden || !stringIsActive(instrument)) return;
    tide.reset();
    mouth.reset();
    if (platformPhrase) {
      platformPhrase = null;
      gesture.reset();
    }
    if (!followStrings.checked) return;
    if (choose.value === 'train' && trainRest.value !== 'pulse') {
      trainArmed = true;
      heldTrainBeats = 0;
      trainStringUntil = performance.now() + 2 * 60000 / Number(tempo.value);
    }
    // The audio clock may have reached the second note between animation frames.
    if (stringTail && bus.context.currentTime >= stringTail.due && stringTail.memory) rememberedPair = stringTail.memory;
    if (rememberedPair && rememberedPair.instrument !== instrument) rememberedPair = null;
    cancelStringTail();
    const at = performance.now(), beatMs = 60000 / Number(tempo.value);
    const previous = pendingString;
    let onset = at;
    if (stringReply.value === 'last' || previous?.instrument !== instrument || at - previous.onset > beatMs) {
      previousString = null;
    } else if (previous.midi === hit.midi || at - previous.onset < 80) {
      // Fingers striking together form one onset. Repeated contact extends the pause.
      onset = previous.onset;
      if (previousString?.midi === hit.midi) previousString = null;
    } else {
      previousString = previous;
    }
    pendingString = { midi: hit.midi, velocity: hit.velocity, sourceNote, instrument, point, onset, at };
    gesture.reset();
    setMixLevel();
  }
  function playStringBeat(time, beatMs, score) {
    if (!pendingString) return false;
    const hit = pendingString;
    if (time - hit.at < beatMs * .5) {
      report(score.title + ' · listening to ' + hit.instrument + ' · ' + hit.sourceNote);
      return true;
    }
    const first = previousString;
    forgetString();
    if (first && hit.onset - first.onset <= beatMs) {
      const intervalMs = Math.round(hit.onset - first.onset);
      const memory = stringReply.value === 'anchor'
        ? { instrument: hit.instrument, firstMidi: first.midi, nextMidi: hit.midi, intervalMs, at: hit.onset }
        : null;
      if (memory && rememberedPair && memory.instrument === rememberedPair.instrument &&
          memory.firstMidi === rememberedPair.firstMidi && memory.nextMidi === rememberedPair.nextMidi &&
          memory.at - rememberedPair.at <= 24 * beatMs &&
          Math.abs(intervalMs - rememberedPair.intervalMs) <= Math.max(45, rememberedPair.intervalMs * .2)) {
        rememberedPair = memory;
        const bass = first.midi <= hit.midi ? first : hit;
        note(Math.max(0, bass.midi - 12), .13 * bass.velocity, { ...score, wave: 'sine', attack: .08, decay: Math.min(1.2, beatMs / 1000) });
        showStringReply(bass, score, time, null, intervalMs, [first.sourceNote, hit.sourceNote]);
        return true;
      }
      const now = bus.context.currentTime, due = now + intervalMs / 1000;
      const shape = { ...score, attack: .035, decay: Math.min(.85, intervalMs / 1000 + .14) };
      note(Math.max(0, first.midi - 12), .22 * first.velocity, shape, bus, now);
      const voice = note(Math.max(0, hit.midi - 12), .22 * hit.velocity, shape, bus, due);
      stringTail = { hit, due, voice, intervalMs, memory };
      if (first.point && hit.point) {
        stringTrace = { from: first.point, to: hit.point, instrument: hit.instrument, start: now, due };
      }
      showStringReply(first, score, time, 1, intervalMs);
    } else {
      note(Math.max(0, hit.midi - 12), .22 * hit.velocity, score);
      showStringReply(hit, score, time);
    }
    return true;
  }
  function drawStringTrace(ctx, width, height, color) {
    if (!stringTrace) return;
    const { from, to, start, due, instrument } = stringTrace;
    const now = bus.context.currentTime;
    const opacity = 1 - clamp((now - due) / .42, 0, 1);
    if (!opacity || !stringIsActive(instrument)) {
      stringTrace = null;
      return;
    }
    const progress = clamp((now - start) / (due - start), 0, 1);
    const x = (from.x + (to.x - from.x) * progress) * width;
    const y = (from.y + (to.y - from.y) * progress) * height;
    ctx.save();
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.globalAlpha = .8 * opacity;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(from.x * width, from.y * height);
    ctx.lineTo(x, y);
    ctx.stroke();
    ctx.globalAlpha = opacity;
    ctx.beginPath();
    ctx.arc(x, y, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  function showStringReply(hit, score, time, step, intervalMs, sourceNotes) {
    const midi = Math.max(0, hit.midi - 12);
    const name = pitchName(midi);
    lastReply = { direction: 'echo', input: 'string', instrument: hit.instrument, sourceNote: hit.sourceNote, midi, note: name };
    if (sourceNotes) Object.assign(lastReply, { response: 'anchor', sourceNotes, intervalMs });
    if (step) Object.assign(lastReply, { phraseStep: step, intervalMs });
    glowAt = time;
    glowPoint = hit.point;
    glowStyle = null;
    glowDirection = 'held';
    report(score.title + ' · ' + hit.instrument + ' · ' + (sourceNotes ? sourceNotes.join(' / ') : hit.sourceNote) + ' → ' + name + (sourceNotes ? ' · repeat bass' : '') + (step ? ' · ' + step + '/2' : '') + ' · ' + tempo.value + ' BPM');
  }
  function stop() {
    resetPigment();
    resetTrain();
    tide.reset();
    mouth.reset();
    generation++;
    resetStrings();
    platformPhrase = pendingString = null;
    const old = bus;
    bus = null;
    labelVoiceMix();
    starting = false;
    if (old) {
      const now = old.context.currentTime;
      old.gain.cancelScheduledValues(now);
      old.gain.setTargetAtTime(0, now, .012);
      for (const voice of voices) voice.stop(now + .06);
      setTimeout(() => old.disconnect(), 90);
    }
    voices.clear();
    lastPointer = glowPoint = null;
    pointerUntil = 0;
    lastReply = null;
    gesture.reset();
    showVoicing();
    report('Off');
  }
  async function start() {
    if (starting || bus) return;
    const ticket = ++generation;
    starting = true;
    report('Starting sound…');
    try {
      const out = await session.getOutputDestination();
      if (ticket !== generation) return;
      bus = out.context.createGain();
      bus.gain.value = mixTarget();
      bus.connect(out);
      labelVoiceMix();
      beat = next = 0;
      starting = false;
      report(document.hidden ? 'Waiting for visible stage' : 'Listening for movement');
    } catch {
      if (ticket === generation) { stop(); report('Sound unavailable · press Start to retry'); }
    }
  }
  function note(midi, strength, score, output = bus, now = output.context.currentTime) {
    const ctx = output.context;
    const osc = ctx.createOscillator(), envelope = ctx.createGain();
    osc.type = score.wave;
    osc.frequency.value = 440 * 2 ** ((midi - 69) / 12);
    envelope.gain.setValueAtTime(0, now);
    const decay = score.decay ?? 1.15;
    envelope.gain.linearRampToValueAtTime(.08 * strength, now + (score.attack ?? .09));
    envelope.gain.exponentialRampToValueAtTime(.0001, now + decay);
    osc.connect(envelope).connect(output);
    voices.add(osc);
    osc.onended = () => { voices.delete(osc); osc.disconnect(); envelope.disconnect(); };
    osc.start(now); osc.stop(now + decay + .05);
    return osc;
  }
  function playGesture(midi, direction, input, score, output = bus) {
    const reply = { direction, input, midi, note:pitchName(midi) };
    const style = gestureStyle();
    if (!style) {
      note(midi, .46, score, output);
      return reply;
    }
    const interval = { fifths:7, octaves:12 }[style.harmony];
    note(midi, interval ? .35 : .46, score, output);
    reply.palette = style.palette;
    reply.harmony = style.harmony;
    if (interval) {
      note(midi + interval, .11, score, output);
      reply.harmonyNote = pitchName(midi + interval);
    }
    return reply;
  }
  function platformPhase() {
    if (!bus) return 'off';
    if (pendingString) return 'strings';
    if (!platformPhrase) return 'listening';
    return platformPhrase.step === 0 ? 'waiting' : 'resolving';
  }
  function playPlatformBeat(direction, input, point, identity, score, time, beatMs) {
    if (platformPhrase && time - platformPhrase.at > beatMs * 2.5) platformPhrase = null;
    if (direction !== 'held') {
      platformPhrase = { direction, input, identity, point: { x: point.x, y: point.y }, step: 0, quietBeatsLeft: Number(restBeats.value) - 1, at: time };
      glowPoint = platformPhrase.point;
      glowAt = time;
      glowDirection = direction;
      glowStyle = gestureStyle();
      report(score.title + ' · ' + input + ' ' + direction + ' · waiting for a pause');
      return;
    }
    const phrase = platformPhrase;
    if (!phrase) {
      report(score.title + ' · listening · ' + tempo.value + ' BPM');
      return;
    }
    if (phrase.quietBeatsLeft > 0) {
      phrase.quietBeatsLeft--;
      phrase.at = time;
      report(score.title + ' · ' + phrase.input + ' · pause 1/2');
      return;
    }
    const midi = score.phrases[phrase.direction][phrase.step];
    if (phrase.step === 0) {
      lastReply = playGesture(midi, phrase.direction, phrase.input, score);
      phrase.step = 1;
      phrase.at = time;
      if (lastReply.palette) showVoicing(lastReply);
    } else {
      note(midi, .27, score);
      lastReply = { direction: phrase.direction, input: phrase.input, midi, note: pitchName(midi) };
      platformPhrase = null;
    }
    lastReply.phraseStep = platformPhrase ? 1 : 2;
    glowStyle = lastReply.palette ? lastReply : gestureStyle();
    glowPoint = phrase.point;
    glowDirection = phrase.direction;
    glowAt = time;
    report(score.title + ' · ' + phrase.input + ' · reply ' + lastReply.phraseStep + '/2 · ' +
      [lastReply.note, lastReply.harmonyNote].filter(Boolean).join(' + '));
  }
  function update(ctx, time, tracking, pointer, width, height) {
    if (!bus || document.hidden) return;
    if (!pointer) {
      lastPointer = null;
      pointerUntil = 0;
    } else {
      if (lastPointer && Math.hypot(pointer.x-lastPointer.x,pointer.y-lastPointer.y) > .002) pointerUntil = time + 1200;
      lastPointer = { x:pointer.x, y:pointer.y };
    }
    const mode = choose.value, score = scores[mode];
    const waitForTrain = mode === 'train' && trainRest.value !== 'pulse';
    const bodyLeads = mode === 'train' && trainLead.value === 'body';
    const freshTrainTarget = target => (!waitForTrain && !bodyLeads) ||
      ((!Number.isFinite(target.lastSeen) || time - target.lastSeen <= CONFIG.lightScore.studies.freshMs) &&
       (!Number.isFinite(target.score) || target.score >= CONFIG.lightScore.studies.confidence));
    const hand = tracking.hands?.find(h => !h.stale && h.palm && freshTrainTarget(h));
    const face = tracking.faces?.find(f => !f.stale && f.center && freshTrainTarget(f));
    const body = tracking.poses?.find(p => !p.stale && p.center && freshTrainTarget(p));
    let target = mode === 'portrait' ? face || hand || body : hand || body || face;
    if (bodyLeads) target = performerActive(tracking) === false ? null : body;
    const livePointer = pointer && (pointer.down || time < pointerUntil);
    const point = livePointer ? pointer : target?.palm || target?.center;
    const input = livePointer ? 'pointer' : !target ? 'rest' : target === hand ? 'hand' : target === face ? 'face' : 'body';
    const beatMs = 60000 / Number(tempo.value);
    if (pendingString && time >= next && (!stringIsActive(pendingString.instrument) || time - pendingString.at > 2 * beatMs)) forgetString();
    if (stringTail && !stringIsActive(stringTail.hit.instrument)) cancelStringTail();
    if (rememberedPair && (!stringIsActive(rememberedPair.instrument) || (pendingString?.onset ?? time) - rememberedPair.at > 24 * beatMs)) rememberedPair = null;
    const playingPair = Boolean(stringTail);
    if (stringTail && bus.context.currentTime >= stringTail.due) {
      if (stringTail.memory) rememberedPair = stringTail.memory;
      showStringReply(stringTail.hit, score, time, 2, stringTail.intervalMs);
      stringTail = null;
    }
    const identity = livePointer ? 'pointer' : input + ':' + (target?.id ?? '');
    if (waitForTrain) {
      const available = Boolean(point) && (livePointer || performerActive(tracking) !== false);
      if (!available) {
        if (trainIdentity !== null) gesture.reset();
        trainIdentity = null;
        heldTrainBeats = 0;
        if (time >= trainStringUntil) trainArmed = false;
      } else if (trainIdentity !== identity) {
        trainIdentity = identity;
        heldTrainBeats = 0;
        gesture.reset();
        if (time >= trainStringUntil) trainArmed = false;
      }
    }
    if (platformPhrase && point && platformPhrase.identity !== identity) platformPhrase = null;
    const mouthFace = mode === 'portrait' && !livePointer && !pendingString && !playingPair && performerActive(tracking) !== false
      && face?.score >= CONFIG.lightScore.faceLinks.minScore ? face : null;
    if (mouth.update(mouthFace, time, bus)) mouth.draw(ctx, mouthFace, width, height, score.color);
    if (mouth.sounding) {
      if (status.textContent !== 'Portrait halo · mouth · A4') {
        lastReply = { direction: 'open', input: 'mouth', midi: 69, note: 'A4' };
        gesture.reset();
        report('Portrait halo · mouth · A4');
      }
      return;
    }
    if (status.textContent === 'Portrait halo · mouth · A4') report('Portrait halo · mouth released');
    if (mode === 'tide' && !pendingString && !playingPair) {
      let pose = null;
      if (performerActive(tracking) !== false) {
        for (const candidate of tracking.poses || []) {
          if (candidate.id == null || candidate.stale || !(candidate.score >= .58) ||
              !Number.isFinite(candidate.center?.x) || !Number.isFinite(candidate.center.y) ||
              !Number.isFinite(candidate.lastSeen) || time - candidate.lastSeen > 350) continue;
          if (!pose) pose = candidate;
          if (candidate.id === tide.id) { pose = candidate; break; }
        }
      }
      const dragging = pointer?.down;
      const source = dragging ? 'pointer' : 'body';
      const center = dragging ? pointer : pose?.center;
      const direction = tide.observe(center, dragging ? 'pointer' : pose?.id,
        dragging ? time : pose?.lastSeen, time, Number(travel.value) / 100, beatMs);
      if (direction) {
        if (!tideOutput) {
          tideOutput = bus.context.createGain();
          tideOutput.connect(bus);
        }
        const midi = Number(tideRoot.value) + (direction === 'rising' ? 7 : 0);
        lastReply = playGesture(midi, direction, source, score, tideOutput);
        glowPoint = { x: center.x, y: center.y };
        glowAt = time;
        glowStyle = lastReply.palette ? lastReply : null;
        glowDirection = direction;
        if (glowStyle) showVoicing(lastReply);
        report('Low tide · ' + source + ' ' + direction + ' · ' + [lastReply.note, lastReply.harmonyNote].filter(Boolean).join(' + '));
      } else if (!center || !glowPoint || time - glowAt > 1650) {
        const message = center ? 'Low tide · listening for vertical movement' : 'Low tide · waiting for body or drag';
        if (status.textContent !== message) report(message);
      }
    }
    if (mode === 'pigment') {
      const measured = readPigment?.(tracking);
      const sign = pigmentPhrase.observe(measured, time);
      if (pigmentReply.value === 'phrase') {
        if (pendingString || playingPair) pigmentAnswer.reset();
        else {
          const before = pigmentAnswer.phase();
          const answer = pigmentAnswer.update(measured, sign, hand?.palm, time, beatMs);
          const phase = pigmentAnswer.phase();
          if (!answer && phase !== before) {
            report(phase === 'waiting for open palm' ? 'Pinch heard · open your palm'
              : phase === 'waiting for rest' ? 'Pair heard · release for the reply' : 'Listening for a pinch');
          }
          if (answer) {
            const midi = readRoot() + 12;
            note(midi, .30, score);
            lastReply = { direction: 'held', input: 'pigment', gesture: 'answer', midi, note: pitchName(midi),
              at: time, pairMs: answer.pairMs, gapMs: answer.gapMs };
            glowPoint = answer.point;
            glowAt = time;
            glowDirection = 'held';
            glowStyle = null;
            report(score.title + ' · pinch → open → rest · ' + lastReply.note);
          }
        }
      } else if (sign && !pendingString && !playingPair) {
        const midi = readRoot() + 12 + (sign === 'open' ? 7 : 0);
        const direction = sign === 'open' ? 'rising' : 'falling';
        lastReply = { ...playGesture(midi, direction, 'pigment', score), gesture: sign, at: time };
        glowPoint = hand?.palm;
        glowAt = time;
        glowStyle = lastReply.palette ? lastReply : null;
        glowDirection = direction;
        if (glowStyle) showVoicing(lastReply);
        report(score.title + ' · ' + (sign === 'open' ? 'open palm' : 'copper pinch') + ' · ' + lastReply.note);
      }
    }
    const movementScore = mode !== 'tide' && mode !== 'pigment';
    const trainNoTracking = waitForTrain && !livePointer && performerActive(tracking) === false;
    if (!pendingString && !playingPair && movementScore) gesture.observe(trainNoTracking ? null : point, identity, time);
    if (time >= next) {
      const stringBeat = playingPair || playStringBeat(time, beatMs, score);
      if (!stringBeat && mode === 'platform') {
        playPlatformBeat(gesture.onBeat(point, Number(travel.value) / 100), input, point, identity, score, time, beatMs);
      } else if (!stringBeat && movementScore) {
        const direction = gesture.onBeat(point, Number(travel.value) / 100);
        const answering = direction !== 'held';
        if (waitForTrain && answering) {
          trainArmed = true;
          heldTrainBeats = 0;
        } else if (waitForTrain && trainRest.value === 'still' && trainArmed && time >= trainStringUntil) {
          heldTrainBeats++;
          if (heldTrainBeats === 2) trainArmed = false;
        }
        const pulse = (point || mode === 'train') && (!waitForTrain || trainArmed) && score.beats.includes(beat % 4);
        if (pulse) {
          const degree = (Math.floor(beat / 4) + (point && point.y < .38 ? 2 : 0)) % score.notes.length;
          note(score.notes[degree], .55, score);
        }
        if (answering) {
          const midi = score.answer[direction];
          lastReply = playGesture(midi, direction, input, score);
          if (lastReply.palette) showVoicing(lastReply);
        }
        if (pulse || answering) {
          glowPoint = point ? { x:point.x, y:point.y } : { x:.25 + .16 * (beat % 4), y:.58 };
          glowAt = time;
          glowStyle = answering && lastReply.palette ? lastReply : null;
          glowDirection = direction;
        }
        const waitLabel = heldTrainBeats === 2 ? 'rest · two held beats' : 'waiting for movement';
        const description = waitForTrain && !trainArmed
          ? score.title + ' · ' + waitLabel + ' · ' + tempo.value + ' BPM'
          : score.title + ' · ' + input + (point ? ' ' + direction : '') + (answering ? ' · ' + [lastReply.note, lastReply.harmonyNote].filter(Boolean).join(' + ') : '') + ' · ' + tempo.value + ' BPM';
        if (description !== status.textContent) report(description);
      }
      beat++; next = time + beatMs;
    }
    drawStringTrace(ctx, width, height, score.color);
    const age = (time - glowAt) / 1250;
    if (!glowPoint || age >= 1) return;
    ctx.save(); ctx.translate(glowPoint.x*width, glowPoint.y*height);
    if (glowDirection === 'sweeping') ctx.scale(1 + .6 * age, 1);
    if (glowDirection === 'rising') ctx.translate(0, -age * height * .065);
    if (glowDirection === 'falling') ctx.translate(0, age * height * .065);
    const palette = glowStyle && CONFIG.lightScore.palettes[glowStyle.palette];
    ctx.strokeStyle = palette ? 'rgb(' + palette[0] + ')' : score.color; ctx.lineWidth = 1.4; ctx.globalAlpha = .68 * (1-age);
    const radius = Math.min(width,height) * (.03 + age * .11);
    for (let i=1; i<=3; i++) {
      ctx.beginPath();
      if (mode === 'tide') {
        const reach = radius * (1 + i * .24);
        const lift = (glowDirection === 'rising' ? -1 : 1) * radius * .4;
        const y = (i - 2) * 4;
        ctx.moveTo(-reach, y);
        ctx.bezierCurveTo(-reach * .4, y + lift, reach * .4, y + lift, reach, y);
      } else if (mode === 'platform') {
        const offset = (i - 2) * radius * .55;
        ctx.rect(offset - radius * .16, -radius * .15, radius * .32, radius * .3);
      } else if (mode === 'train') { ctx.moveTo(-radius, i*4); ctx.lineTo(radius, i*4); }
      else ctx.ellipse(0,0,radius*i/3,radius*i/(mode === 'veil' ? 8 : 3),-.22,0,Math.PI*2);
      ctx.stroke();
    }
    if (glowStyle?.harmonyNote && palette) {
      // The soft second voice leaves a second wavefront around the gesture.
      ctx.strokeStyle = 'rgb(' + palette[1] + ')';
      ctx.globalAlpha *= .65;
      ctx.beginPath();
      ctx.arc(0, 0, radius * 1.24, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }
  geometryMode.onchange = () => {
    tide.reset();
    platformPhrase = glowStyle = glowPoint = null;
    gesture.reset();
    if (lastReply?.input !== 'string') lastReply = null;
    showVoicing();
    save();
  };
  function setVoiceCapture(active, state) {
    let nextMix = state?.playing ? 'playing' : 'idle';
    if (active && state?.phase !== 'requesting') nextMix = 'recording';
    if (voiceCapture === active && loopMix === nextMix) return;
    const previousGain = voiceGain();
    voiceCapture = active;
    loopMix = nextMix;
    if (voiceGain() !== previousGain) setMixLevel(voiceGain() > previousGain ? .15 : .04);
    mouth.setSoundEnabled(mouthVoice.checked && !voiceCapture);
    showMovementHint();
  }
  mouthVoice.onchange = () => {
    mouth.setSoundEnabled(mouthVoice.checked && !voiceCapture);
    showMovementHint();
    save();
  };
  followStrings.onchange = stringReply.onchange = () => {
    showStringHint();
    resetStrings();
    if (lastReply?.input === 'string') lastReply = null;
    save();
  };
  pigmentReply.onchange = () => {
    resetPigment();
    lastReply = glowPoint = glowStyle = null;
    showMovementHint();
    showVoicing();
    report(bus ? 'Listening for movement' : 'Off');
    save();
  };
  trainLead.onchange = trainRest.onchange = () => { resetTrain(); gesture.reset(); showMovementHint(); save(); };
  tideRoot.onchange = () => {
    tide.reset();
    showMovementHint();
    save();
  };
  restBeats.onchange = () => {
    platformPhrase = null;
    gesture.reset();
    save();
  };
  travel.oninput = () => {
    tide.reset();
    travelValue.textContent = travel.value;
    platformPhrase = null;
    gesture.reset();
    save();
  };
  choose.onchange = () => { resetPigment(); resetTrain(); tide.reset(); mouth.reset(); platformPhrase = null; showMovementHint(); resetStrings(); gesture.reset(); glowPoint = null; lastReply = null; tempo.value = scores[choose.value].bpm; beat = next = 0; showVoicing(); save(); };
  tempo.oninput = () => { panel.querySelector('[data-bpm-value]').textContent = tempo.value; save(); };
  choose.addEventListener('change', () => { panel.querySelector('[data-bpm-value]').textContent = tempo.value; });
  panel.querySelector('[data-bpm-value]').textContent = tempo.value;
  function setVoiceRoom(enabled) {
    voiceRoom.checked = enabled;
    setMixLevel(.06);
    save();
  }
  voiceRoom.onchange = () => setVoiceRoom(voiceRoom.checked);
  if (loopRoomToggle) loopRoomToggle.onchange = () => setVoiceRoom(loopRoomToggle.checked);
  level.oninput = () => { setMixLevel(); save(); };
  if (pigmentToggle) pigmentToggle.onclick = () => {
    if (choose.value === 'pigment' && (starting || bus)) { stop(); return; }
    if (choose.value !== 'pigment') {
      if (starting || bus) stop();
      choose.value = 'pigment';
      choose.dispatchEvent(new Event('change'));
    }
    void start();
  };
  for (const button of transports) button.onclick = () => bus || starting ? stop() : start();
  labelCaptureScore();
  document.addEventListener('visibilitychange', () => {
    if (!bus) return;
    resetPigment();
    resetTrain();
    tide.reset();
    mouth.reset();
    // Keep an explicitly started score armed across a tab switch. Drop old gestures
    // and begin at the next visible frame, without replaying missed beats.
    resetStrings();
    platformPhrase = null;
    setMixLevel();
    const now = bus.context.currentTime;
    if (document.hidden) {
      for (const voice of voices) voice.stop(now + .06);
      voices.clear();
    }
    lastPointer = glowPoint = null;
    gesture.reset();
    pointerUntil = next = 0;
    report(document.hidden ? 'Waiting for visible stage' : 'Listening for movement');
  });
  window.addEventListener('pagehide', stop);
  showMovementHint();
  showVoicing();
  report('Off');
  return {
    preferences:getPreferences, restorePreferences,
    resetFilmMotion() {
      resetPigment();
      if (lastReply?.input === 'pigment') lastReply = null;
      tide.reset();
      gesture.reset();
      mouth.reset();
      resetTrain();
    },
    setRadioActive(active) {
      if (radioActive === active) return;
      radioActive = active;
      labelVoiceMix();
    },
    prepareHomeScore(template) {
      const platform = template === 'platform';
      restorePreferences({
        version: 1, template, bpm: scores[template].bpm, level: 42, travel: platform ? 4 : 6,
        voiceRoom: voiceRoom.checked, mouthVoice: mouthVoice.checked, restBeats: platform ? 2 : 1, followStrings: true, geometryMode: 'frost',
      });
    },
    update, start, stop, setVoiceCapture, stringPlayed, active: () => Boolean(bus || starting),
    snapshot: () => ({
      active: Boolean(bus || starting), template: choose.value, title: scores[choose.value].title, bpm: +tempo.value,
      ...(radioActive && voiceGain() < 1 ? { radioRoomDb: Math.round(20 * Math.log10(voiceGain())) } : {}),
      ...(bus && voiceGain() < 1 ? { voiceRoomDb: Math.round(20 * Math.log10(voiceGain())) } : {}),
      ...(choose.value === 'train' ? { trainRest: trainRest.value, trainLead: trainLead.value, trainWaiting: trainRest.value !== 'pulse' && !trainArmed } : {}),
      ...(choose.value === 'pigment' ? { pigmentReply: pigmentReply.value,
        ...(pigmentReply.value === 'phrase' ? { phrasePhase: bus ? pigmentAnswer.phase() : 'off' } : {}) } : {}),
      ...(choose.value === 'tide' ? { tideRoot: Number(tideRoot.value), tideRootName: pitchName(Number(tideRoot.value)) } : {}),
      ...(choose.value === 'platform' ? { phrasePhase: platformPhase(), restBeats: Number(restBeats.value) } : {}),
      geometryMode: geometryMode.value, followStrings: followStrings.checked, stringReply: stringReply.value, travelPercent: +travel.value, lastReply: lastReply ? { ...lastReply, ...(lastReply.sourceNotes ? { sourceNotes: [...lastReply.sourceNotes] } : {}) } : null,
    }),
  };
}
