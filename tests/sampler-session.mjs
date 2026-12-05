import assert from 'node:assert/strict';
import { createSamplerSession } from '../sampler-session.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((next, fail) => {
    resolve = next;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function createTrack() {
  return {
    readyState: 'live',
    stopCalls: 0,
    stop() {
      this.stopCalls += 1;
      this.readyState = 'ended';
    },
  };
}

function createStream(track = createTrack()) {
  return {
    track,
    getTracks: () => [track],
    getAudioTracks: () => [track],
  };
}

class FakeAudioContext {
  static instances = [];

  constructor() {
    this.state = 'suspended';
    this.resumeCalls = 0;
    this.closeCalls = 0;
    this.destination = new FakeAudioNode('speakers');
    this.gains = [];
    this.compressors = [];
    this.mediaElementSources = [];
    this.mediaDestinations = [];
    this.constants = [];
    FakeAudioContext.instances.push(this);
  }

  createGain() {
    const gain = new FakeAudioNode('gain');
    gain.gain = { value: 0 };
    this.gains.push(gain);
    return gain;
  }

  createDynamicsCompressor() {
    const node = new FakeAudioNode('mix-limiter');
    for (const name of ['threshold', 'knee', 'ratio', 'attack', 'release']) node[name] = { value: 0 };
    this.compressors.push(node);
    return node;
  }

  createConstantSource() {
    const source = new FakeAudioNode('constant');
    source.offset = {value: 1};
    source.start = () => { source.started = true; };
    source.stop = () => { source.stopped = true; };
    this.constants.push(source);
    return source;
  }

  createMediaStreamDestination() {
    const track = createTrack();
    const destination = new FakeAudioNode('performance-capture');
    destination.stream = createStream(track);
    this.mediaDestinations.push(destination);
    return destination;
  }

  createMediaElementSource(element) {
    const source = new FakeAudioNode('media-element');
    source.element = element;
    this.mediaElementSources.push(source);
    return source;
  }

  async resume() {
    this.resumeCalls += 1;
    this.state = 'running';
  }

  async close() {
    this.closeCalls += 1;
    this.state = 'closed';
  }
}

class FakeAudioNode {
  constructor(name) {
    this.name = name;
    this.connections = [];
    this.disconnectCalls = [];
  }

  connect(destination) {
    this.connections.push(destination);
    return destination;
  }

  disconnect(destination) {
    this.disconnectCalls.push(destination || null);
    this.connections = destination
      ? this.connections.filter((connection) => connection !== destination)
      : [];
  }
}

const stream = createStream();
let mediaRequests = 0;
const environment = {
  AudioContext: FakeAudioContext,
  navigator: {
    mediaDevices: {
      async getUserMedia(constraints) {
        mediaRequests += 1;
        assert.deepEqual(constraints, { audio: true, video: false });
        return stream;
      },
    },
  },
};

const session = createSamplerSession({ environment });
assert.deepEqual(session.getState(), { audioReady: false, micActive: false, mediaElementRouteCount: 0, destroyed: false });
assert.equal(FakeAudioContext.instances.length, 0, 'constructing a session must not create audio');
assert.equal(mediaRequests, 0, 'constructing a session must not request a microphone');

const context = await session.getAudioContext();
assert.equal(context, await session.getAudioContext());
assert.equal(context.resumeCalls, 1);
assert.equal(FakeAudioContext.instances.length, 1);

const output = await session.getOutputDestination();
assert.equal(output, await session.getOutputDestination(), 'all engines share one output bus');
assert.equal(output.gain.value, 1);
assert.equal(context.compressors.length, 1, 'overlapping layers share one mix limiter');
const limiter = context.compressors[0];
assert.deepEqual(output.connections, [limiter], 'all layers pass through the same limiter');
assert.deepEqual(limiter.connections, [context.destination], 'the protected mix forwards to speakers');
assert.ok(limiter.threshold.value < 0 && limiter.ratio.value >= 8, 'the limiter leaves headroom for overlapping sources');
assert.equal(context.mediaDestinations.length, 0, 'speaker output alone does not create a capture destination');
assert.equal(mediaRequests, 0, 'speaker output must not request a microphone');

const voiceElement = { id: 'narration' };
const voiceRoute = await session.routeMediaElement(voiceElement);
assert.equal(await session.routeMediaElement(voiceElement), voiceRoute, 'an element receives one stable audio route');
assert.equal(context.mediaElementSources.length, 1, 'routing a local voice creates one source after an explicit action');
assert.equal(voiceRoute.source.connections.includes(voiceRoute.gain), true, 'voice source feeds its local gain');
assert.equal(voiceRoute.gain.connections.includes(output), true, 'voice gain feeds the shared output bus');
assert.equal(session.getState().mediaElementRouteCount, 1);
assert.equal(mediaRequests, 0, 'routing a local voice must not request a microphone');

const performanceStream = await session.getPerformanceCaptureStream();
assert.equal(performanceStream, await session.getPerformanceCaptureStream(), 'an active capture stream is reused');
assert.equal(context.mediaDestinations.length, 1);
const firstPerformanceDestination = context.mediaDestinations[0];
assert.equal(context.constants.length, 1);
assert.equal(context.constants[0].offset.value, 0);
assert.equal(context.constants[0].started, true);
assert.deepEqual(context.constants[0].connections, [firstPerformanceDestination]);
assert.equal(limiter.connections.includes(firstPerformanceDestination), true, 'capture receives the same protected mix as speakers');
assert.equal(mediaRequests, 0, 'performance capture never calls getUserMedia');
session.releasePerformanceCaptureStream();
assert.equal(context.constants[0].stopped, true);
assert.deepEqual(context.constants[0].connections, []);
assert.equal(firstPerformanceDestination.stream.track.stopCalls, 1, 'releasing capture stops its output track');
assert.equal(limiter.connections.includes(firstPerformanceDestination), false, 'releasing capture detaches only capture routing');
assert.deepEqual(limiter.connections, [context.destination], 'speaker routing survives capture release');

const nextPerformanceStream = await session.getPerformanceCaptureStream();
assert.notEqual(nextPerformanceStream, performanceStream, 'a released capture stream is never reused');
assert.equal(context.mediaDestinations.length, 2);
const secondPerformanceDestination = context.mediaDestinations[1];

assert.equal(await session.getMicStream(), stream);
assert.equal(await session.getMicStream(), stream);
assert.equal(mediaRequests, 1, 'an active recording stream must be reused');
assert.equal(session.getState().micActive, true);
session.releaseMicStream();
assert.equal(stream.track.stopCalls, 1);
assert.equal(session.getState().micActive, false);

session.destroy();
await Promise.resolve();
assert.equal(context.closeCalls, 1);
assert.equal(secondPerformanceDestination.stream.track.stopCalls, 1, 'destroy releases an active capture stream');
assert.deepEqual(output.connections, [], 'destroy disconnects the shared output bus');
assert.deepEqual(limiter.connections, [], 'destroy disconnects the mix limiter');
assert.deepEqual(session.getState(), { audioReady: false, micActive: false, mediaElementRouteCount: 0, destroyed: true });
await assert.rejects(session.getOutputDestination(), /sampler session destroyed/);
await assert.rejects(session.getPerformanceCaptureStream(), /sampler session destroyed/);

const pendingRequest = deferred();
const lateStream = createStream();
const pendingSession = createSamplerSession({
  environment: {
    AudioContext: FakeAudioContext,
    navigator: { mediaDevices: { getUserMedia: () => pendingRequest.promise } },
  },
});
const pendingMic = pendingSession.getMicStream();
pendingSession.releaseMicStream();
pendingRequest.resolve(lateStream);
await assert.rejects(pendingMic, /microphone request cancelled/);
assert.equal(lateStream.track.stopCalls, 1, 'a late permission result must be stopped exactly once');
assert.equal(pendingSession.getState().micActive, false);
pendingSession.destroy();

console.log('MythTrace sampler session: pass');

const sources = new Map();
const requested = [];
const micChoice = createSamplerSession({ environment: { navigator: { mediaDevices: {
  getUserMedia({ audio, video }) {
    assert.equal(video, false);
    const id = audio.deviceId.exact;
    requested.push(id);
    const permission = deferred();
    sources.set(id, permission);
    return permission.promise;
  },
} } } });
const stale = micChoice.getMicStream('desk');
const fresh = micChoice.getMicStream('stage');
const oldTrack = createStream();
sources.get('desk').resolve(oldTrack);
await assert.rejects(stale, /cancelled/);
assert.equal(oldTrack.track.stopCalls, 1);
const same = micChoice.getMicStream('stage');
assert.deepEqual(requested, ['desk', 'stage']);
const selectedTrack = createStream();
sources.get('stage').resolve(selectedTrack);
assert.equal(await fresh, selectedTrack);
assert.equal(await same, selectedTrack);
micChoice.destroy();
assert.equal(selectedTrack.track.stopCalls, 1);
