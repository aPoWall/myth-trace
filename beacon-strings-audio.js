import { CONFIG, clamp } from './config.js';
import { midiNoteFrequency } from './music-engine.js';

const layers = ['hands', 'air', 'particles'];

export function createBeaconStringsAudio({ session, config = CONFIG.kosmodrom.stringAudio, getMix }) {
  const plucks = new Set();
  const layerGenerations = layers.map(() => 0);
  const air = config.air;
  const particles = config.particles;
  const hands = config.hands;
  let generation = 0;
  let noiseContext;
  let noise;

  function mixLevels() {
    const mix = getMix();
    return layers.map(layer => clamp(Number(mix?.[layer])));
  }

  function airNoise(context) {
    if (noiseContext === context) return noise;
    const length = Math.ceil(context.sampleRate * (air.attack + air.hold + air.release));
    noise = context.createBuffer(1, length, context.sampleRate);
    const samples = noise.getChannelData(0);
    for (let index = 0; index < samples.length; index += 1) samples[index] = Math.random() * 2 - 1;
    noiseContext = context;
    return noise;
  }

  function stopVoice(voice) {
    voice.dispose();
    voice.source.stop(voice.source.context.currentTime);
  }

  function stop() {
    generation += 1;
    for (const voices of plucks) for (const voice of voices) stopVoice(voice);
  }

  function stopLayer(layer) {
    const index = layers.indexOf(layer);
    if (index < 0) return;
    layerGenerations[index] += 1;
    for (const voices of plucks) {
      for (const voice of voices) if (voice.layer === layer) stopVoice(voice);
    }
  }

  function sound(voices, layer, source, output, start, pan, level, shape, filter = null) {
    const context = output.context;
    const envelope = context.createGain();
    const stereo = context.createStereoPanner();
    stereo.pan.value = clamp(pan, -1, 1);
    if (filter) source.connect(filter).connect(envelope);
    else source.connect(envelope);
    envelope.connect(stereo).connect(output);

    const attackAt = start + shape.attack;
    const releaseAt = attackAt + shape.hold;
    const end = releaseAt + shape.release;
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(level, attackAt);
    envelope.gain.setValueAtTime(level, releaseAt);
    envelope.gain.setTargetAtTime(0, releaseAt, shape.release / 5);
    envelope.gain.setValueAtTime(0, end);

    const voice = { source, layer, dispose() {
      source.onended = null;
      source.disconnect();
      filter?.disconnect();
      envelope.disconnect();
      stereo.disconnect();
      voices.delete(voice);
      if (!voices.size) plucks.delete(voices);
    } };
    voices.add(voice);
    source.onended = voice.dispose;
    source.start(start);
    source.stop(end);
  }

  async function pluck({ midi, fingerIndex, tension, velocity, x, u } = {}) {
    const strength = clamp(velocity);
    if (strength === 0 || !Number.isInteger(midi) || midi < 0 || midi > 127) return false;
    const initial = mixLevels();
    if (!initial.some(Boolean)) return false;
    const token = generation;
    const layerTokens = layerGenerations.slice();
    let output;
    try { output = await session.getOutputDestination(); } catch { return false; }
    if (token !== generation) return false;
    const [handsLevel, airLevel, particlesLevel] = mixLevels().map((level, index) =>
      layerTokens[index] === layerGenerations[index] ? Math.min(level, initial[index]) : 0);
    if (!handsLevel && !airLevel && !particlesLevel) return false;

    if (plucks.size >= config.maxPlucks) {
      for (const voice of plucks.values().next().value) stopVoice(voice);
    }
    const voices = new Set();
    plucks.add(voices);
    const context = output.context;
    const time = context.currentTime;
    const frequency = midiNoteFrequency(midi, CONFIG.music.tuning);
    const pan = (clamp(x ?? .5) * 2 - 1) * config.pan;
    const taut = clamp(tension);
    const finger = clamp(fingerIndex ?? 1, 0, 4) / 4;

    if (handsLevel) {
      const source = context.createOscillator();
      source.type = 'triangle';
      source.frequency.value = frequency;
      const articulation = config.fingerBrightness * (1 - finger);
      const shape = { ...hands, attack: hands.attack * (1 + articulation), release: hands.release * (1 + taut * articulation) };
      sound(voices, 'hands', source, output, time, pan, handsLevel * strength * hands.gain, shape);
    }
    if (airLevel) {
      const source = context.createBufferSource();
      source.buffer = airNoise(context);
      const filter = context.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = frequency * (air.filterRatio + taut);
      filter.Q.value = air.filterQ;
      sound(voices, 'air', source, output, time + air.tailDelay, pan, airLevel * strength * air.gain, air, filter);
    }
    if (particlesLevel) {
      const scatter = particles.spread * (1 + Math.abs(clamp(u ?? .5) * 2 - 1));
      particles.ratios.forEach((ratio, index) => {
        const source = context.createOscillator();
        source.type = 'sine';
        source.frequency.value = frequency * ratio;
        const offset = (index - (particles.ratios.length - 1) / 2) * scatter;
        const gain = particlesLevel * strength * particles.gain / (index + 1);
        sound(voices, 'particles', source, output, time + index * particles.interval, pan + offset, gain, particles);
      });
    }
    return true;
  }

  return Object.freeze({ pluck, stop, stopLayer });
}
