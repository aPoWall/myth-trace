import { CONFIG } from './config.js';

// A quiet signal gets the requested gain. The smooth knee leaves room for
// codec peaks when a louder layer enters the recorded mix.
function recordingCurve(gainDb) {
  const gain = 10 ** (gainDb / 20);
  const knee = 0.6;
  const headroom = 0.25;
  return Float32Array.from({ length: 4097 }, (_, index) => {
    const sample = (index / 2048 - 1) * gain;
    const amplitude = Math.abs(sample);
    if (amplitude <= knee) return sample;
    return Math.sign(sample) * (knee + headroom * Math.tanh((amplitude - knee) / headroom));
  });
}

/**
 * Owns the recorder/sampler browser resources without requesting either at boot.
 * Recording tracks are released after each take; the AudioContext lasts until unload.
 */
export function createSamplerSession({ environment = globalThis, config = CONFIG } = {}) {
  let audioContext = null;
  let micStream = null;
  let micPromise = null;
  let micGeneration = 0;
  let requestedMic = '';
  let outputDestination = null;
  let outputContext = null;
  let mixLimiter = null;
  let stageAnalyser = null;
  const stageSpectrum = new Uint8Array(512);
  const stageWave = new Float32Array(1024);
  const stageSignal = { rms: 0, bass: 0 };
  let performanceDestination = null;
  let captureSilence = null;
  let captureShaper = null;
  let performanceStream = null;
  const mediaElementRoutes = new Map();
  let destroyed = false;

  async function getAudioContext() {
    if (destroyed) throw new Error('sampler session destroyed');
    if (audioContext?.state === 'closed') audioContext = null;
    if (!audioContext) {
      const AudioContextClass = environment.AudioContext || environment.webkitAudioContext;
      if (!AudioContextClass) throw new Error('Web Audio is unsupported');
      audioContext = new AudioContextClass();
    }
    if (audioContext.state === 'suspended') await audioContext.resume?.();
    if (audioContext.state && audioContext.state !== 'running') {
      throw new Error(`AudioContext is ${audioContext.state}`);
    }
    return audioContext;
  }

  async function getMicStream(deviceId = '') {
    if (destroyed) throw new Error('sampler session destroyed');
    if (deviceId !== requestedMic) releaseMicStream();
    requestedMic = deviceId;
    const activeTrack = micStream?.getAudioTracks?.().find((track) => track.readyState !== 'ended');
    if (activeTrack) return micStream;
    if (micPromise) return micPromise;
    const mediaDevices = environment.navigator?.mediaDevices;
    if (!mediaDevices?.getUserMedia) {
      throw new Error('microphone recording requires a supported localhost/HTTPS browser');
    }
    const generation = micGeneration;
    const audio = deviceId ? { deviceId: { exact: deviceId } } : true;
    micPromise = mediaDevices.getUserMedia({ audio, video: false }).then((stream) => {
      if (destroyed || generation !== micGeneration) {
        for (const track of stream.getTracks?.() || []) track.stop?.();
        throw new Error(destroyed ? 'sampler session destroyed' : 'microphone request cancelled');
      }
      micStream = stream;
      return stream;
    }).finally(() => { if (generation === micGeneration) micPromise = null; });
    return micPromise;
  }

  /**
   * The one mixing point for every engine master. It is intentionally lazy:
   * opening the stage still creates neither an AudioContext nor an audio route.
   */
  async function getOutputDestination() {
    const context = await getAudioContext();
    if (destroyed) throw new Error('sampler session destroyed');
    if (outputDestination && outputContext === context) return outputDestination;

    releasePerformanceCaptureStream();
    try { outputDestination?.disconnect?.(); } catch (_) { /* best effort teardown */ }
    try { mixLimiter?.disconnect?.(); } catch (_) { /* best effort teardown */ }

    if (!context.createGain || !context.destination) {
      throw new Error('Web Audio output routing is unsupported');
    }
    outputDestination = context.createGain();
    outputDestination.gain.value = 1;
    mixLimiter = context.createDynamicsCompressor();
    for (const [name, value] of Object.entries(config.performanceMix)) mixLimiter[name].value = value;
    outputDestination.connect(mixLimiter);
    mixLimiter.connect(context.destination);
    stageAnalyser?.disconnect?.();
    stageAnalyser = context.createAnalyser?.() || null;
    if (stageAnalyser) {
      stageAnalyser.fftSize = stageWave.length;
      mixLimiter.connect(stageAnalyser);
    }
    outputContext = context;
    return outputDestination;
  }

  function sampleStageOutput() {
    if (!stageAnalyser || outputContext?.state !== 'running') {
      stageSignal.rms = stageSignal.bass = 0;
      return stageSignal;
    }
    stageAnalyser.getFloatTimeDomainData(stageWave);
    stageAnalyser.getByteFrequencyData(stageSpectrum);
    let squares = 0;
    for (const value of stageWave) squares += value * value;
    stageSignal.rms = Math.sqrt(squares / stageWave.length);
    const lowEnd = Math.max(2, Math.floor(240 * stageWave.length / outputContext.sampleRate));
    let low = 0;
    for (let i = 1; i < lowEnd; i++) low += stageSpectrum[i];
    stageSignal.bass = stageSignal.rms > .002 ? low / ((lowEnd - 1) * 255) : 0;
    return stageSignal;
  }

  /**
   * Returns a MediaStream mixed from the shared output bus. This is an explicit
   * performance-capture action; it never calls getUserMedia or changes mic state.
   */
  async function getPerformanceCaptureStream(trimDb = 0) {
    if (![0, 6, 12].includes(trimDb)) throw new RangeError('Unsupported recording gain');
    await getOutputDestination();
    if (destroyed) throw new Error('sampler session destroyed');
    if (performanceStream) return performanceStream;

    const context = outputContext;
    if (!context?.createMediaStreamDestination) {
      throw new Error('Web Audio performance capture is unsupported');
    }
    performanceDestination = context.createMediaStreamDestination();
    performanceStream = performanceDestination.stream;
    if (!performanceStream?.getTracks) {
      performanceDestination = null;
      performanceStream = null;
      throw new Error('Web Audio performance capture stream is unavailable');
    }
    try {
      // Chrome may end the encoded audio at the last sounding phrase. A silent
      // source keeps timestamps flowing to the recorder during musical rests.
      captureSilence = context.createConstantSource();
      captureSilence.offset.value = 0;
      captureSilence.connect(performanceDestination);
      captureSilence.start();
      if (trimDb === 0) {
        mixLimiter.connect(performanceDestination);
      } else {
        captureShaper = context.createWaveShaper();
        captureShaper.curve = recordingCurve(trimDb);
        captureShaper.oversample = '2x';
        captureShaper.connect(performanceDestination);
        mixLimiter.connect(captureShaper);
      }
    } catch (error) {
      releasePerformanceCaptureStream();
      throw error;
    }
    return performanceStream;
  }

  /**
   * Routes an explicitly played local media element through the same output bus
   * as the synth and sampler. This keeps narration audible on the selected Mac
   * output and includes it in an opted-in performance capture. The route is
   * lazy: no AudioContext, source node or audio is created at boot.
   */
  async function routeMediaElement(element) {
    if (destroyed) throw new Error('sampler session destroyed');
    if (!element || typeof element !== 'object') {
      throw new TypeError('media element route requires an HTMLMediaElement');
    }
    const output = await getOutputDestination();
    const context = outputContext;
    const existing = mediaElementRoutes.get(element);
    if (existing?.context === context) return existing;
    if (!context?.createMediaElementSource || !context?.createGain) {
      throw new Error('Web Audio media-element routing is unsupported');
    }
    if (existing) {
      try { existing.source?.disconnect?.(); } catch (_) { /* best effort teardown */ }
      try { existing.gain?.disconnect?.(); } catch (_) { /* best effort teardown */ }
      mediaElementRoutes.delete(element);
    }
    const source = context.createMediaElementSource(element);
    const gain = context.createGain();
    gain.gain.value = 1;
    source.connect(gain);
    gain.connect(output);
    const route = Object.freeze({ context, source, gain, output });
    mediaElementRoutes.set(element, route);
    return route;
  }

  function releasePerformanceCaptureStream() {
    if (captureSilence) {
      try { captureSilence.stop(); } catch { /* start may have failed */ }
      captureSilence.disconnect();
      captureSilence = null;
    }
    const destination = performanceDestination;
    const stream = performanceStream;
    performanceDestination = null;
    performanceStream = null;
    try {
      if (destination && mixLimiter) mixLimiter.disconnect?.(captureShaper || destination);
    } catch (_) { /* browser nodes may already be disconnected */ }
    captureShaper?.disconnect();
    captureShaper = null;
    try { destination?.disconnect?.(); } catch (_) { /* best effort teardown */ }
    for (const track of stream?.getTracks?.() || []) {
      try { track.stop?.(); } catch (_) { /* best effort teardown */ }
    }
  }

  function releaseMicStream() {
    micGeneration += 1;
    micPromise = null;
    requestedMic = '';
    for (const track of micStream?.getTracks?.() || []) track.stop?.();
    micStream = null;
  }

  function getState() {
    return Object.freeze({
      audioReady: audioContext?.state === 'running',
      micActive: Boolean(micStream?.getAudioTracks?.().some((track) => track.readyState !== 'ended')),
      mediaElementRouteCount: mediaElementRoutes.size,
      destroyed,
    });
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    releaseMicStream();
    releasePerformanceCaptureStream();
    for (const route of mediaElementRoutes.values()) {
      try { route.source?.disconnect?.(); } catch (_) { /* best effort teardown */ }
      try { route.gain?.disconnect?.(); } catch (_) { /* best effort teardown */ }
    }
    mediaElementRoutes.clear();
    try { outputDestination?.disconnect?.(); } catch (_) { /* best effort teardown */ }
    try { mixLimiter?.disconnect?.(); } catch (_) { /* best effort teardown */ }
    mixLimiter = null;
    outputDestination = null;
    outputContext = null;
    stageAnalyser?.disconnect?.();
    stageAnalyser = null;
    audioContext?.close?.().catch?.(() => {});
    audioContext = null;
  }

  return Object.freeze({
    getAudioContext,
    getMicStream,
    releaseMicStream,
    getOutputDestination,
    sampleStageOutput,
    getPerformanceCaptureStream,
    releasePerformanceCaptureStream,
    routeMediaElement,
    getState,
    destroy,
  });
}
