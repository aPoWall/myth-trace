import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createVoiceLooper } from '../voice-looper.js';

function deferred() {
  let resolve, reject;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function track(label = 'USB voice') {
  return Object.assign(new EventTarget(), {
    label, readyState: 'live',
    stop() { this.readyState = 'ended'; },
  });
}

function stream(input = track()) {
  return { input, getAudioTracks: () => [input], getTracks: () => [input] };
}

function fixture({ requestMic, loadWorklet, requestOutput } = {}) {
  const rate = 8000;
  const sources = [];
  const captures = [];
  const filters = [];
  const delays = [];
  const requests = [];
  const statuses = [];
  const mic = stream();
  const timers = new Map();
  const document = Object.assign(new EventTarget(), { hidden: false });
  const context = {
    currentTime: 1,
    sampleRate: rate,
    audioWorklet: { addModule: loadWorklet || (async () => {}) },
    createGain: () => audioNode({ gain: { value: 1, setTargetAtTime(value) { this.value = value; } } }),
    createBiquadFilter() {
      const filter = audioNode({ frequency: { value: 350 } });
      filters.push(filter);
      return filter;
    },
    createDelay() {
      const delay = audioNode({ delayTime: { value: 0 } });
      delays.push(delay);
      return delay;
    },
    createBuffer(channels, frames, sampleRate) {
      assert.equal(channels, 1);
      const samples = new Float32Array(frames);
      return { duration: frames / sampleRate, length: frames, sampleRate, getChannelData: () => samples };
    },
    createBufferSource() {
      const source = audioNode({
        start(at, offset = 0) { this.at = at; this.offset = offset; },
        stop() { this.stopped = true; },
      });
      sources.push(source);
      return source;
    },
    createMediaStreamSource: media => audioNode({ media }),
  };
  function audioNode(values = {}) {
    return {
      context, connections: [],
      connect(target) { this.connections.push(target); return target; },
      disconnect() { this.connections.length = 0; },
      ...values,
    };
  }
  context.destination = audioNode();
  const bus = context.createGain();
  class Worklet {
    constructor(_, name, { processorOptions }) {
      this.name = name;
      this.maxFrames = processorOptions.maxFrames;
      Object.assign(this, audioNode());
      this.port = {
        postMessage: message => { this.lastMessage = message; },
        close() {},
      };
      captures.push(this);
    }
  }
  const environment = Object.assign(new EventTarget(), {
    AudioWorkletNode: Worklet,
    Blob, document,
    navigator: { mediaDevices: { getUserMedia(constraints) {
      requests.push(constraints);
      return requestMic ? requestMic() : Promise.resolve(mic);
    } } },
  });
  const looper = createVoiceLooper({
    config: {
      maxLayers: 2, maxDuration: 2, minDuration: .25, edgeFadeSeconds: .006,
      startLeadSeconds: .025, parameterLagSeconds: .015, maxCaptureGraceMs: 250,
      finishTimeoutMs: 1500, gain: .65,
      echo: { delay: .28, feedback: .28, wet: .34, warmupSeconds: 2.5 },
      radio: { highpassHz: 350, lowpassHz: 2800 },
    },
    getOutputDestination: async () => requestOutput ? requestOutput(bus) : bus,
    environment,
    onStatus: snapshot => statuses.push(snapshot),
    setTimer(callback, delay) {
      const id = Symbol();
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimer: id => timers.delete(id),
  });
  function captured({ length = rate, firstFrame = rate, value = .4 } = {}) {
    captures.at(-1).port.onmessage?.({ data: { samples: new Float32Array(length).fill(value), firstFrame } });
  }
  return { looper, mic, captures, captured, context, bus, sources, filters, delays, requests, statuses, timers, document, rate };
}

async function firstLoop(rig) {
  await rig.looper.startRecording('selected-123');
  const finish = rig.looper.finishRecording();
  rig.captured();
  await finish;
}

test('phrase position follows the audio clock through pre-roll, wraps and transport changes', async () => {
  const rig = fixture();
  const { looper, context, sources } = rig;
  assert.equal(looper.getPositionSeconds(), 0);
  await firstLoop(rig);
  const start = sources[0].at;
  assert.equal(looper.getPositionSeconds(), 0, 'scheduled pre-roll');
  context.currentTime = start + 3.375;
  assert.ok(Math.abs(looper.getPositionSeconds() - .375) < 1 / rig.rate);
  looper.stop();
  assert.equal(looper.getPositionSeconds(), 0);
  await looper.play();
  assert.equal(looper.getPositionSeconds(), 0, 'replay starts a new phrase');
  context.currentTime = sources.at(-1).at + .5;
  assert.ok(Math.abs(looper.getPositionSeconds() - .5) < 1 / rig.rate);
  looper.undo();
  assert.equal(looper.getPositionSeconds(), 0, 'removing the final layer clears the clock');
});

test('requested device records without monitor and releases before playback', async () => {
  const rig = fixture();
  const { looper, requests, mic, captures, sources, bus, context, statuses } = rig;
  assert.equal(looper.getState().phase, 'idle');
  assert.equal(requests.length, 0);
  await looper.startRecording('selected-123');
  assert.deepEqual(requests[0].audio.deviceId, { exact: 'selected-123' });
  assert.equal(requests[0].video, false);
  assert.equal(looper.getState().inputLabel, 'USB voice');
  assert.equal(looper.getState().recording, true);
  assert.equal(captures[0].connections[0].gain.value, 0);
  assert.equal(captures[0].connections[0].connections[0], context.destination);
  assert.equal(sources.length, 0);
  const finish = looper.finishRecording();
  assert.equal(mic.input.readyState, 'ended');
  assert.equal(looper.getState().phase, 'finishing');
  rig.captured();
  await finish;
  assert.equal(looper.getState().playing, true);
  assert.equal(looper.getState().duration, 1);
  assert.equal(looper.getState().layerCount, 1);
  assert.ok(statuses.some(snapshot => snapshot.phase === 'playing'));
  assert.ok(sources[0].loop);
  assert.equal(sources[0].buffer.getChannelData(0)[0], 0);
  const reachesBus = node => node === bus || node.connections.some(reachesBus);
  assert.ok(reachesBus(sources[0]));
});

test('new layer wraps at the first loop boundary and obeys the layer limit', async () => {
  const rig = fixture({ requestMic: async () => stream() });
  const { looper, context, sources, captures, rate, requests } = rig;
  await firstLoop(rig);
  context.currentTime = 2.25;
  await looper.startRecording();
  assert.equal(Object.hasOwn(requests[1].audio, 'deviceId'), false);
  assert.equal(captures[1].maxFrames, rate);
  const finish = looper.finishRecording();
  const baseAt = sources[0].at;
  rig.captured({ length: 4000, firstFrame: Math.round((baseAt + .75) * rate) });
  await finish;
  const samples = sources[1].buffer.getChannelData(0);
  assert.ok(samples[1000] > .3);
  assert.equal(samples[2500], 0);
  assert.ok(samples[7000] > .3);
  assert.equal(sources[1].buffer.duration, 1);
  assert.ok(Math.abs(sources[1].offset - .25) < 1 / rate);
  await looper.startRecording();
  assert.equal(requests.length, 2);
  assert.equal(looper.getState().layerCount, 2);
  assert.equal(looper.getState().playing, true);
  looper.undo();
  assert.equal(sources[0].stopped, undefined);
  assert.ok(sources[1].stopped);
  assert.equal(looper.getState().layerCount, 1);
});

test('hidden tab stops an active or late microphone stream without erasing a finished loop', async () => {
  const pending = deferred();
  const rig = fixture({ requestMic: () => pending.promise });
  const { looper, document, captures } = rig;
  const start = looper.startRecording();
  assert.equal(looper.getState().busy, true);
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  const late = stream();
  pending.resolve(late);
  await start;
  assert.equal(late.input.readyState, 'ended');
  assert.equal(captures.length, 0);
  assert.equal(looper.getState().busy, false);

  const playingRig = fixture();
  await firstLoop(playingRig);
  playingRig.document.hidden = true;
  playingRig.document.dispatchEvent(new Event('visibilitychange'));
  assert.ok(playingRig.sources[0].stopped);
  assert.equal(playingRig.looper.getState().layerCount, 1);
  assert.equal(playingRig.looper.getState().playing, false);
});

test('panic or a worklet timeout invalidates pending completion', async () => {
  const rig = fixture();
  const { looper, captures, mic, timers } = rig;
  await looper.startRecording();
  const finish = looper.finishRecording();
  const staleHandler = captures[0].port.onmessage;
  looper.panic();
  await finish;
  staleHandler({ data: { samples: new Float32Array(4000), firstFrame: 0 } });
  assert.equal(mic.input.readyState, 'ended');
  assert.equal(looper.getState().layerCount, 0);
  assert.equal(looper.getState().playing, false);
  assert.equal(timers.size, 0);

  const timeoutRig = fixture();
  await timeoutRig.looper.startRecording();
  const timeoutFinish = timeoutRig.looper.finishRecording();
  for (const { callback } of [...timeoutRig.timers.values()]) callback();
  await timeoutFinish;
  assert.equal(timeoutRig.looper.getState().busy, false);
  assert.match(timeoutRig.looper.getState().error, /timed out/i);
});

test('effects change without restarting playback and can be replayed after stop', async () => {
  const rig = fixture();
  await firstLoop(rig);
  const { looper, sources, filters, delays } = rig;
  looper.setEffect('echo');
  assert.equal(looper.getState().effect, 'echo');
  assert.ok(delays.some(node => node.delayTime.value === .28 && node.connections.length));
  looper.setEffect('radio');
  assert.equal(looper.getState().effect, 'radio');
  assert.ok(filters.some(node => node.type === 'highpass' && node.frequency.value === 350));
  assert.ok(filters.some(node => node.type === 'lowpass' && node.frequency.value === 2800));
  assert.equal(sources.length, 1);
  looper.stop();
  assert.ok(sources[0].stopped);
  assert.ok(delays.every(node => !node.connections.length));
  await looper.play();
  assert.equal(sources.length, 2);
  assert.equal(looper.getState().playing, true);
  looper.clear();
  assert.equal(looper.getState().layerCount, 0);
  assert.equal(looper.getState().phase, 'idle');
});

test('an already-granted stream is released if worklet setup fails', async () => {
  const rig = fixture({ loadWorklet: async () => { throw new Error('module missing'); } });
  await rig.looper.startRecording();
  assert.equal(rig.mic.input.readyState, 'ended');
  assert.equal(rig.looper.getState().busy, false);
  assert.match(rig.looper.getState().error, /module missing/);
});


test('an audio output error arriving after stop does not overwrite the stopped state', async () => {
  const route = deferred();
  let requests = 0;
  const rig = fixture({ requestOutput: bus => requests++ ? route.promise : bus });
  await firstLoop(rig);
  rig.looper.stop();
  const play = rig.looper.play();
  assert.equal(rig.looper.getState().phase, 'starting');
  rig.looper.panic();
  route.reject(new Error('stale audio setup'));
  await play;
  assert.equal(rig.looper.getState().lastEvent, 'panic');
  assert.equal(rig.looper.getState().error, '');
});

test('panic tells a live worklet to discard its PCM buffer', async () => {
  const rig = fixture();
  await rig.looper.startRecording();
  rig.looper.panic();
  assert.equal(rig.captures[0].lastMessage, 'cancel');
  assert.equal(rig.mic.input.readyState, 'ended');
});

test('an open mic is released if audio graph setup stalls', async () => {
  const load = deferred();
  const rig = fixture({ loadWorklet: () => load.promise });
  const start = rig.looper.startRecording();
  await Promise.resolve();
  await Promise.resolve();
  for (const { callback } of [...rig.timers.values()]) callback();
  assert.equal(rig.mic.input.readyState, 'ended');
  assert.equal(rig.looper.getState().busy, false);
  load.resolve();
  await start;
  assert.equal(rig.captures.length, 0);
});

test('the worklet can finish at its cap without another click', async () => {
  const rig = fixture();
  await rig.looper.startRecording();
  rig.captured({ length: 16000 });
  assert.equal(rig.mic.input.readyState, 'ended');
  assert.equal(rig.looper.getState().duration, 2);
  assert.equal(rig.looper.getState().playing, true);
  assert.equal(rig.timers.size, 0);
});

test('a rejected specific microphone never falls back to another device', async () => {
  const rig = fixture({ requestMic: async () => { throw new DOMException('Selected device is gone', 'NotFoundError'); } });
  await rig.looper.startRecording('missing-device');
  assert.equal(rig.requests.length, 1);
  assert.match(rig.looper.getState().error, /selected device is gone/i);
  assert.equal(rig.looper.getState().busy, false);
});
