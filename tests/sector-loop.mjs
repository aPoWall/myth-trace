import assert from 'node:assert/strict';
import test from 'node:test';
import { createSectorInput } from '../kosmodrom.js';

test('a repeating phrase retraces its scan and yields to a stronger radio or microphone', () => {
  const sector = createSectorInput();
  const loop = { rms: .1, brightness: .8, phase: .25 };
  function sample(time, extra = {}) {
    sector.sample({ time, dt: 1, loop, ...extra });
  }
  sample(0);
  assert.equal(sector.source, 'voice-loop');
  assert.equal(sector.micTone, 'Listening');
  const first = [...sector.centers];
  sample(1000, { loop: { ...loop, phase: .75 } });
  assert.ok(sector.centers[0] < first[0] - .3);
  sample(2000);
  assert.deepEqual([...sector.centers], first);
  sample(3000, { sampleLevel: .8, site: 3 });
  assert.equal(sector.source, 'sample');
  sample(4000, { mic: .5, bass: .7 });
  assert.equal(sector.source, 'microphone');
  assert.equal(sector.micTone, 'Low voice');
  sample(5000, { loop: { ...loop, rms: 0 } });
  sample(6000, { loop: null });
  assert.equal(sector.source, 'standby');
  assert.equal(sector.levels[3], 0);
});

test('the soundtrack scans in film time and yields to a louder phrase or pad', () => {
  const sector = createSectorInput();
  const clip = { rms: .09, brightness: .6, phase: .1 };
  const loop = { rms: .04, brightness: .1, phase: .7 };
  const sample = (overrides = {}) => sector.sample({ time: 1000, dt: 1, loop, clip, ...overrides });
  sample();
  assert.equal(sector.source, 'clip-sound');
  const left = sector.centers[0], height = sector.centers[1];
  sample({ clip: { ...clip, phase: .9, brightness: .9 } });
  assert.ok(sector.centers[0] > left + .4);
  assert.ok(sector.centers[1] > height);
  sample({ loop: { ...loop, rms: .18 } });
  assert.equal(sector.source, 'voice-loop');
  sample({ sampleLevel: .8 });
  assert.equal(sector.source, 'sample');
  sample({ loop: null, clip: { ...clip, rms: 0 } });
  assert.equal(sector.levels[3], 0);
});
