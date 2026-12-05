import { CONFIG } from './config.js?v=clip-scan-20261205.1';

const { fftSize, crossoverHz } = CONFIG.kosmodrom.soundtrackScan;

// Read a copy of the post-fader signal. The meter has no audible output.
export function createPlaybackMeter(output) {
  const analyser = output.context.createAnalyser();
  analyser.fftSize = fftSize;
  output.connect(analyser);
  const samples = new Float32Array(analyser.fftSize);
  const lowpass = 1 - Math.exp(-2 * Math.PI * crossoverHz / output.context.sampleRate);
  const signal = { rms: 0, brightness: 0, phase: 0 };
  function read(phase) {
    analyser.getFloatTimeDomainData(samples);
    let low = samples[0], power = 0, treblePower = 0;
    for (const value of samples) {
      low += lowpass * (value - low);
      power += value * value;
      treblePower += (value - low) ** 2;
    }
    signal.rms = Math.sqrt(power / samples.length);
    signal.brightness = power ? Math.min(1, treblePower / power) : 0;
    signal.phase = phase;
    return signal;
  }
  function disconnect() {
    output.disconnect(analyser);
    analyser.disconnect();
  }
  return { read, disconnect };
}
