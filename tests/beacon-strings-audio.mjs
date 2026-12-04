import assert from 'node:assert/strict';
import { createBeaconStringsAudio } from '../beacon-strings-audio.js';

const config = {
  maxPlucks: 2, pan: .72, fingerBrightness: .14,
  hands: {gain:.25, attack:.012, hold:.04, release:.32},
  air: {gain:.13, attack:.045, hold:.07, release:.28, tailDelay:.12, filterQ:.85, filterRatio:3},
  particles: {gain:.13, attack:.007, hold:.015, release:.23, spread:.26, interval:.085, ratios:[2,3,4]},
};
const strike = { midi: 69, fingerIndex: 1, tension: .4, velocity: .8, x: .6, u: .5 };

function fixture(initialMix, pending = null) {
  const starts = [];
  const ends = [];
  const sources = [];
  const params = [];
  let mix = initialMix;
  let lookups = 0;
  let noiseBuffers = 0;
  const context = {
    currentTime: 2,
    sampleRate: 1000,
    createGain: () => node({ gain: parameter() }),
    createStereoPanner: () => node({ pan: parameter() }),
    createBiquadFilter: () => node({ frequency: parameter(), Q: parameter() }),
    createOscillator: () => source('oscillator'),
    createBufferSource: () => source('noise'),
    createBuffer(_, length) {
      noiseBuffers++;
      return { getChannelData: () => new Float32Array(length) };
    },
  };
  function parameter() {
    const calls = [];
    const put = (type, value, time) => calls.push({type, value, time});
    const result = {
      value: 0, calls,
      setValueAtTime: (value, time) => put('set', value, time),
      linearRampToValueAtTime: (value, time) => put('linear', value, time),
      setTargetAtTime: (value, time) => put('target', value, time),
    };
    params.push(result);
    return result;
  }
  function node(fields = {}) {
    return {
      context, downstream: null,
      connect(next) { this.downstream = next; return next; },
      disconnect() { this.downstream = null; },
      ...fields,
    };
  }
  function source(kind) {
    const result = node({
      kind, frequency: parameter(),
      start(time) { starts.push({ source: this, time }); },
      stop(time) { ends.push({ source: this, time }); },
    });
    sources.push(result);
    return result;
  }
  const output = node();
  const session = {
    async getOutputDestination() {
      lookups++;
      await pending;
      return output;
    },
  };
  const instrument = createBeaconStringsAudio({ session, config, getMix: () => mix });
  return {
    instrument, output, context, starts, ends, sources, params,
    setMix(next) { mix = next; },
    lookups: () => lookups,
    noiseBuffers: () => noiseBuffers,
  };
}

const quiet = fixture({ hands: 0, air: 0, particles: 0 });
assert.equal(await quiet.instrument.pluck(strike), false);
assert.equal(quiet.lookups(), 0, 'disarmed events perform no context or output lookup');

const hands = fixture({ hands: true });
assert.equal(await hands.instrument.pluck(strike), true);
assert.ok(hands.starts.some(({ source }) => source.frequency.value === 440), 'a tuned finger pluck keeps its base MIDI pitch');
for (const { source } of hands.starts) {
  let downstream = source;
  while (downstream.downstream) downstream = downstream.downstream;
  assert.equal(downstream, hands.output, 'each note reaches the shared output');
}
const originalAttack = hands.params.find(({calls}) => calls.some(({type}) => type === 'linear')).calls[1].time;
assert.equal(await hands.instrument.pluck({ ...strike, fingerIndex: 4, midi: 72 }), true);
assert.ok(hands.starts.some(({ source }) => Math.abs(source.frequency.value - 523.251) < .001));
assert.ok(hands.params.filter(({calls}) => calls.some(({type}) => type === 'linear'))
  .some(({calls}) => calls[1].time !== originalAttack), 'different fingers articulate the string differently');
assert.equal(await hands.instrument.pluck(strike), true);
assert.equal(hands.starts[0].source.downstream, null, 'the oldest pluck is cut when the voice budget is full');

const air = fixture({ air: 1 });
assert.equal(await air.instrument.pluck(strike), true);
assert.equal(air.starts[0].source.kind, 'noise', 'Air has its own resonant breath');
assert.equal(air.starts[0].time, air.context.currentTime + config.air.tailDelay);
assert.equal(air.noiseBuffers(), 1);
await air.instrument.pluck(strike);
assert.equal(air.noiseBuffers(), 1, 'Air reuses noise within the shared context');

const particles = fixture({ particles: 1 });
assert.equal(await particles.instrument.pluck(strike), true);
assert.deepEqual(particles.starts.map(({ source }) => source.frequency.value), [880, 1320, 1760]);
assert.deepEqual(particles.starts.map(({ time }) => time), config.particles.ratios.map((_, index) => 2 + index * config.particles.interval));
particles.instrument.stop();
assert.ok(particles.sources.every(({downstream}) => downstream === null), 'panic disconnects even future strikes immediately');
assert.equal(particles.ends.filter(({time}) => time === particles.context.currentTime).length, particles.sources.length);

const independent = fixture({ hands: 1, air: 1, particles: 1 });
await independent.instrument.pluck(strike);
independent.instrument.stopLayer('air');
assert.ok(independent.sources.every(source => Boolean(source.downstream) === (source.kind !== 'noise')),
  'muting Air cancels its breath while the other routes finish');

let unblock;
const starting = fixture({ hands: 1, particles: 1 }, new Promise(resolve => { unblock = resolve; }));
const latePluck = starting.instrument.pluck(strike);
starting.instrument.stop();
const resumedPluck = starting.instrument.pluck(strike);
unblock();
assert.equal(await latePluck, false, 'panic invalidates a pluck waiting for the bus');
assert.equal(await resumedPluck, true, 'explicit new plucks after stop are still playable');

let unblockMute;
const mute = fixture({ air: 1 }, new Promise(resolve => { unblockMute = resolve; }));
const pendingMute = mute.instrument.pluck(strike);
mute.setMix({ particles: 1 });
unblockMute();
assert.equal(await pendingMute, false, 'changing layer selection during bus startup never reassigns old input');
assert.equal(mute.sources.length, 0);

let unblockLayer;
const mutedLayer = fixture({ hands: 1, air: 1 }, new Promise(resolve => { unblockLayer = resolve; }));
const pendingLayer = mutedLayer.instrument.pluck(strike);
mutedLayer.instrument.stopLayer('air');
unblockLayer();
assert.equal(await pendingLayer, true);
assert.ok(mutedLayer.sources.every(source => source.kind !== 'noise'), 'a newly toggled layer cannot play its old note');

console.log('MythTrace Beacon Strings audio: pass');
