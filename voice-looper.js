import { CONFIG } from './config.js';
import { encodeWav, resample } from './rap-vocal-dsp.js';

const processorName = 'mythtrace-voice-looper';
const workletLoads = new WeakMap();
const effects = new Set(['dry', 'echo', 'radio']);

// The same module can be loaded in the page and in the AudioWorklet scope.
if (typeof AudioWorkletProcessor === 'function' && typeof registerProcessor === 'function') {
  class VoiceLoopCapture extends AudioWorkletProcessor {
    constructor({ processorOptions }) {
      super();
      this.samples = new Float32Array(processorOptions.maxFrames);
      this.startFrame = processorOptions.startFrame;
      this.firstFrame = 0;
      this.written = 0;
      this.port.onmessage = ({ data }) => {
        if (data === 'finish') this.finish();
        else if (data === 'cancel') this.samples = null;
      };
    }

    finish() {
      if (!this.samples) return;
      const samples = this.samples.subarray(0, this.written);
      this.samples = null;
      this.port.postMessage({ samples, firstFrame: this.firstFrame }, [samples.buffer]);
    }

    process(inputs) {
      // Web Audio initializes the untouched output to silence each quantum.
      if (!this.samples) return false;
      const input = inputs[0]?.[0];
      if (!input) return true;
      const skip = Math.max(0, this.startFrame - currentFrame);
      if (skip >= input.length) return true;
      const frames = Math.min(input.length - skip, this.samples.length - this.written);
      if (!this.written) this.firstFrame = currentFrame + skip;
      for (let frame = 0; frame < frames; frame += 1) {
        this.samples[this.written + frame] = input[skip + frame];
      }
      this.written += frames;
      if (this.written === this.samples.length) this.finish();
      return Boolean(this.samples);
    }
  }
  registerProcessor(processorName, VoiceLoopCapture);
}

function loadWorklet(context) {
  if (!context.audioWorklet) throw new Error('AudioWorklet requires localhost or HTTPS');
  if (!workletLoads.has(context)) {
    const load = context.audioWorklet.addModule(import.meta.url).catch(error => {
      workletLoads.delete(context);
      throw error;
    });
    workletLoads.set(context, load);
  }
  return workletLoads.get(context);
}

function disconnect(node) {
  try { node?.disconnect(); } catch { /* Already detached. */ }
}

function stopSource(source) {
  try { source?.stop(); } catch { /* Already stopped or never started. */ }
  disconnect(source);
}

function releaseStream(stream) {
  for (const track of stream?.getTracks?.() || []) {
    try { track.stop(); } catch { /* Already released. */ }
  }
}

function setParam(param, value, time, lag) {
  if (lag && param.setTargetAtTime) {
    param.cancelScheduledValues?.(time);
    param.setTargetAtTime(value, time, lag);
  } else {
    param.value = value;
  }
}

function shapeGraph(graph, config, effect, layerCount, lag = 0) {
  const time = graph.context.currentTime;
  setParam(graph.dry.gain, effect === 'radio' ? 0 : 1, time, lag);
  setParam(graph.radio.gain, effect === 'radio' ? 1 : 0, time, lag);
  setParam(graph.echoInput.gain, effect === 'echo' ? 1 : 0, time, lag);
  setParam(graph.wet.gain, effect === 'echo' ? config.echo.wet : 0, time, lag);
  setParam(graph.feedback.gain, effect === 'echo' ? config.echo.feedback : 0, time, lag);
  setParam(graph.master.gain, config.gain / Math.max(1, layerCount), time, lag);
}

function makeGraph(context, output, config, effect, count) {
  const input = context.createGain();
  const dry = context.createGain();
  const highpass = context.createBiquadFilter();
  const lowpass = context.createBiquadFilter();
  const radio = context.createGain();
  const echoInput = context.createGain();
  const delay = context.createDelay(config.echo.delay);
  const feedback = context.createGain();
  const wet = context.createGain();
  const master = context.createGain();
  highpass.type = 'highpass';
  highpass.frequency.value = config.radio.highpassHz;
  lowpass.type = 'lowpass';
  lowpass.frequency.value = config.radio.lowpassHz;
  delay.delayTime.value = config.echo.delay;
  input.connect(dry).connect(master);
  input.connect(highpass).connect(lowpass).connect(radio).connect(master);
  input.connect(echoInput).connect(delay).connect(wet).connect(master);
  delay.connect(feedback).connect(delay);
  master.connect(output);
  const nodes = [input, dry, highpass, lowpass, radio, echoInput, delay, feedback, wet, master];
  const graph = { context, output, nodes, input, dry, radio, echoInput, wet, feedback, master };
  shapeGraph(graph, config, effect, count);
  return graph;
}

function scheduleSource(graph, buffer, at, offset = 0) {
  const source = graph.context.createBufferSource();
  source.buffer = buffer;
  source.loop = true;
  source.connect(graph.input);
  try { source.start(at, offset); } catch (error) {
    disconnect(source);
    throw error;
  }
  return source;
}

function wrap(value, length) {
  return ((value % length) + length) % length;
}

export function createVoiceLooper({
  config = CONFIG.voiceLooper,
  getAudioContext,
  getOutputDestination,
  onStatus = () => {},
  environment = globalThis,
  setTimer = environment.setTimeout?.bind(environment),
  clearTimer = environment.clearTimeout?.bind(environment),
} = {}) {
  const layers = [];
  let capture = null;
  let pendingPlay = null;
  let graph = null;
  let anchorTime = 0;
  let effect = 'dry';
  let inputLabel = '';
  let lastEvent = 'ready';
  let error = '';
  let destroyed = false;

  function supported() {
    return typeof environment.AudioWorkletNode === 'function'
      && typeof environment.navigator?.mediaDevices?.getUserMedia === 'function';
  }

  function getPositionSeconds() {
    if (!graph || !layers.length) return 0;
    const elapsed = Math.max(0, graph.context.currentTime - anchorTime);
    return elapsed % layers[0].buffer.duration;
  }

  // Sample the audible mix after layer gain and effects. The export path does not need a meter.
  function readPlaybackSignal() {
    if (!graph) return null;
    if (!graph.meter) {
      const analyser = graph.context.createAnalyser();
      analyser.fftSize = 1024;
      graph.master.connect(analyser);
      graph.nodes.push(analyser);
      graph.meter = {
        analyser, samples: new Float32Array(analyser.fftSize),
        lowpass: 1 - Math.exp(-2 * Math.PI * 850 / graph.context.sampleRate),
        signal: { rms: 0, brightness: 0, phase: 0 },
      };
    }
    const { analyser, samples, lowpass, signal } = graph.meter;
    analyser.getFloatTimeDomainData(samples);
    let low = samples[0], power = 0, treblePower = 0;
    for (const value of samples) {
      low += lowpass * (value - low);
      power += value * value;
      treblePower += (value - low) ** 2;
    }
    signal.rms = Math.sqrt(power / samples.length);
    signal.brightness = power ? Math.min(1, treblePower / power) : 0;
    signal.phase = getPositionSeconds() / layers[0].buffer.duration;
    return signal;
  }

  function getState() {
    const duration = layers[0]?.buffer.duration || 0;
    return Object.freeze({
      phase: capture?.phase || (pendingPlay ? 'starting' : graph ? 'playing' : layers.length ? 'stopped' : 'idle'),
      recording: capture?.phase === 'recording',
      busy: Boolean(capture || pendingPlay),
      playing: Boolean(graph),
      layerCount: layers.length,
      maxLayers: config.maxLayers,
      duration,
      maxDuration: config.maxDuration,
      captureLimit: duration || config.maxDuration,
      effect,
      inputLabel,
      supported: supported(),
      error,
      lastEvent,
    });
  }

  function report(event, message = '') {
    lastEvent = event;
    error = message;
    const state = getState();
    try { onStatus(state); } catch { /* An observer cannot interrupt audio cleanup. */ }
    return state;
  }

  function beginPlayback(context, output) {
    if (graph?.context === context && graph.output === output) return;
    stopPlayback();
    graph = makeGraph(context, output, config, effect, layers.length);
    anchorTime = Math.ceil((context.currentTime + config.startLeadSeconds) * context.sampleRate) / context.sampleRate;
    try {
      for (const layer of layers) layer.source = scheduleSource(graph, layer.buffer, anchorTime);
    } catch (error) {
      stopPlayback();
      throw error;
    }
  }

  function stopPlayback() {
    for (const layer of layers) {
      stopSource(layer.source);
      layer.source = null;
    }
    for (const node of graph?.nodes || []) disconnect(node);
    graph = null;
  }

  function releaseInput(request) {
    request.track?.removeEventListener?.('ended', request.handleEnded);
    request.track = null;
    disconnect(request.input);
    request.input = null;
    releaseStream(request.stream);
    request.stream = null;
  }

  function closeCapture(request) {
    capture = null;
    if (request.timer != null) clearTimer?.(request.timer);
    request.timer = null;
    releaseInput(request);
    if (request.recorder) {
      request.recorder.port.onmessage = null;
      request.recorder.onprocessorerror = null;
      request.recorder.port.postMessage('cancel');
      request.recorder.port.close();
    }
    disconnect(request.recorder);
    disconnect(request.sink);
    request.recorder = request.sink = null;
  }

  function failCapture(request, cause) {
    if (capture !== request) return getState();
    closeCapture(request);
    const state = report('capture-error', cause?.message || String(cause));
    request.resolve(state);
    return state;
  }

  function commitCapture(request, { samples, firstFrame }) {
    if (capture !== request) return;
    closeCapture(request);
    const { context, output } = request;
    if (!(samples instanceof Float32Array) || samples.length < Math.ceil(config.minDuration * context.sampleRate)) {
      request.resolve(report('too-short', `Record at least ${config.minDuration} s`));
      return;
    }
    try {
      const base = layers[0]?.buffer;
      const rate = base?.sampleRate || context.sampleRate;
      const length = base?.length || Math.min(samples.length, request.maxFrames);
      const layer = { buffer: context.createBuffer(1, length, rate), source: null };
      const pcm = layer.buffer.getChannelData(0);
      const recorded = rate === context.sampleRate ? samples : resample(samples, context.sampleRate, rate);
      const frames = Math.min(length, recorded.length);
      const offset = base ? wrap(Math.round((firstFrame / context.sampleRate - anchorTime) * rate), length) : 0;
      const fade = Math.max(1, Math.round(config.edgeFadeSeconds * rate));
      for (let frame = 0; frame < frames; frame += 1) {
        const edge = Math.min(1, frame / fade, (frames - 1 - frame) / fade);
        pcm[(offset + frame) % length] = recorded[frame] * edge;
      }
      if (base) {
        const at = Math.max(anchorTime, context.currentTime + config.startLeadSeconds);
        layer.source = scheduleSource(graph, layer.buffer, at, wrap(at - anchorTime, base.duration));
        layers.push(layer);
        shapeGraph(graph, config, effect, layers.length, config.parameterLagSeconds);
      } else {
        layers.push(layer);
        try { beginPlayback(context, output); } catch (error) {
          layers.pop();
          throw error;
        }
      }
      request.resolve(report('layer-added'));
    } catch (error) {
      request.resolve(report('playback-error', error?.message || String(error)));
    }
  }

  async function getRoute() {
    const output = await getOutputDestination();
    const context = output?.context || await getAudioContext?.();
    if (!output || !context) throw new Error('The stage audio output is unavailable');
    return { context, output };
  }

  async function startRecording(deviceId = '') {
    if (destroyed || capture || pendingPlay || environment.document?.hidden) return getState();
    if (!supported()) return report('unsupported', 'Microphone loops need AudioWorklet and a localhost or HTTPS microphone');
    if (layers.length >= config.maxLayers) return report('layer-limit', `The loop is full (${config.maxLayers} layers)`);

    const request = { phase: 'requesting', timer: null };
    request.done = new Promise(resolve => { request.resolve = resolve; });
    capture = request;
    inputLabel = '';
    report('requesting');
    if (capture !== request) return getState();

    const selected = typeof deviceId === 'string' ? deviceId.trim() : '';
    const audio = { ...CONFIG.audio.musicMicrophone };
    if (selected) audio.deviceId = { exact: selected };
    try {
      const mic = environment.navigator.mediaDevices.getUserMedia({ audio, video: false }).then(stream => {
        if (capture !== request) {
          releaseStream(stream);
          return;
        }
        request.stream = stream;
        request.timer = setTimer?.(() => failCapture(request, new Error('Voice recorder setup timed out')), config.finishTimeoutMs);
      });
      const [route] = await Promise.all([getRoute(), mic]);
      if (capture !== request) return getState();
      request.context = route.context;
      request.output = route.output;
      const { context, output } = route;
      const track = request.stream?.getAudioTracks?.().find(track => track.readyState !== 'ended');
      if (!track) throw new Error('No live microphone track');
      request.track = track;
      request.handleEnded = () => failCapture(request, new Error('Microphone disconnected'));
      track.addEventListener?.('ended', request.handleEnded, { once: true });
      inputLabel = track.label || '';
      await loadWorklet(context);
      if (capture !== request) return getState();
      if (track.readyState === 'ended') throw new Error('Microphone disconnected');

      const base = layers[0]?.buffer;
      if (base) beginPlayback(context, output);
      request.maxFrames = base
        ? Math.round(base.duration * context.sampleRate)
        : Math.floor(config.maxDuration * context.sampleRate);
      const startFrame = base ? Math.max(0, Math.round(anchorTime * context.sampleRate)) : 0;
      request.recorder = new environment.AudioWorkletNode(context, processorName, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        channelCountMode: 'explicit',
        outputChannelCount: [1],
        processorOptions: { maxFrames: request.maxFrames, startFrame },
      });
      request.sink = context.createGain();
      request.sink.gain.value = 0;
      request.input = context.createMediaStreamSource(request.stream);
      request.recorder.port.onmessage = ({ data }) => commitCapture(request, data);
      request.recorder.onprocessorerror = () => failCapture(request, new Error('Voice recorder failed'));
      request.input.connect(request.recorder).connect(request.sink).connect(context.destination);
      request.phase = 'recording';
      const timeout = request.maxFrames / context.sampleRate * 1000 + config.maxCaptureGraceMs;
      if (request.timer != null) clearTimer?.(request.timer);
      request.timer = setTimer?.(() => { void finishRecording(); }, timeout);
      return report('recording');
    } catch (error) {
      return failCapture(request, error);
    }
  }

  function finishRecording() {
    const request = capture;
    if (!request) return Promise.resolve(getState());
    if (request.phase === 'requesting') {
      closeCapture(request);
      request.resolve(report('capture-cancelled'));
    } else if (request.phase === 'recording') {
      request.phase = 'finishing';
      releaseInput(request);
      if (request.timer != null) clearTimer?.(request.timer);
      request.timer = setTimer?.(() => failCapture(request, new Error('Voice recorder timed out')), config.finishTimeoutMs);
      report('finishing');
      if (capture === request) {
        try { request.recorder.port.postMessage('finish'); } catch (error) { failCapture(request, error); }
      }
    }
    return request.done;
  }

  async function play() {
    if (destroyed || capture || pendingPlay || graph || !layers.length || environment.document?.hidden) return getState();
    const request = {};
    pendingPlay = request;
    report('starting');
    if (pendingPlay !== request) return getState();
    try {
      const { context, output } = await getRoute();
      if (pendingPlay !== request) return getState();
      beginPlayback(context, output);
      pendingPlay = null;
      return report('playing');
    } catch (error) {
      if (pendingPlay !== request) return getState();
      pendingPlay = null;
      return report('playback-error', error?.message || String(error));
    }
  }

  function stop(reason = 'stopped', erase = false) {
    const request = capture;
    if (request) closeCapture(request);
    pendingPlay = null;
    stopPlayback();
    if (erase) {
      layers.length = 0;
      inputLabel = '';
    }
    const state = report(reason);
    request?.resolve(state);
    return state;
  }

  function clear() {
    return stop('cleared', true);
  }

  function undo() {
    if (capture || pendingPlay || !layers.length) return getState();
    stopSource(layers.pop().source);
    if (!layers.length) stopPlayback();
    else if (graph) shapeGraph(graph, config, effect, layers.length, config.parameterLagSeconds);
    return report('layer-removed');
  }

  function setEffect(nextEffect) {
    if (destroyed || !effects.has(nextEffect) || nextEffect === effect) return getState();
    effect = nextEffect;
    if (graph) shapeGraph(graph, config, effect, layers.length, config.parameterLagSeconds);
    return report('effect-changed');
  }

  async function exportLoop() {
    const buffers = layers.map(layer => layer.buffer);
    const base = buffers[0];
    if (!base) return null;
    const OfflineContext = environment.OfflineAudioContext || environment.webkitOfflineAudioContext;
    if (!OfflineContext) throw new Error('Local WAV rendering is unavailable');
    const warmup = effect === 'dry' ? 0 : Math.ceil(config.echo.warmupSeconds / base.duration) * base.length;
    const context = new OfflineContext(1, warmup + base.length, base.sampleRate);
    const offlineGraph = makeGraph(context, context.destination, config, effect, buffers.length);
    for (const buffer of buffers) scheduleSource(offlineGraph, buffer, 0);
    const rendered = await context.startRendering();
    const samples = rendered.getChannelData(0).subarray(warmup);
    return new environment.Blob([encodeWav([samples], base.sampleRate)], { type: 'audio/wav' });
  }

  function onVisibilityChange() {
    if (environment.document.hidden && (capture || pendingPlay || graph)) stop('hidden');
  }

  function onPageHide() {
    if (capture || pendingPlay || graph) stop('hidden');
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    environment.document?.removeEventListener('visibilitychange', onVisibilityChange);
    environment.removeEventListener?.('pagehide', onPageHide);
    clear();
  }

  environment.document?.addEventListener('visibilitychange', onVisibilityChange);
  environment.addEventListener?.('pagehide', onPageHide);
  return Object.freeze({ startRecording, finishRecording, play, stop, panic: () => stop('panic'), clear,
    undo, setEffect, exportLoop, getState, getPositionSeconds, readPlaybackSignal, destroy });
}
