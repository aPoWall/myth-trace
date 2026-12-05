import assert from 'node:assert/strict';
import { createScoreGesture } from '../beacon-score.js';

const gesture = createScoreGesture();
let time = 0;
function sample(x, y, id = 'face:1') {
  const point = {x, y};
  gesture.observe(point, id, time += 17);
  return point;
}

let point = sample(.5, .5);
for (let i = 0; i < 80; i++) point = sample(.5 + .005 * (-1) ** i, .5);
assert.equal(gesture.onBeat(point, .06), 'held', 'Jitter remains within the dead zone');

point = sample(.5, .47);
assert.equal(gesture.onBeat(point, .06), 'held');
point = sample(.5, .425);
assert.equal(gesture.onBeat(point, .06), 'rising', 'A slow lift can span several beats');
assert.equal(gesture.onBeat(point, .06), 'held', 'A gesture plays only once');
sample(.5, .55);
point = sample(.5, .43);
assert.equal(gesture.onBeat(point, .06), 'falling', 'A short excursion survives until the next beat');

point = sample(.8, .2, 'face:2');
assert.equal(gesture.onBeat(point, .06), 'held', 'New subject starts at its own position');
point = sample(.87, .21, 'face:2');
assert.equal(gesture.onBeat(point, .06), 'sweeping');
time += 700;
point = sample(.25, .6, 'face:2');
assert.equal(gesture.onBeat(point, .06), 'held', 'A long tracking gap starts a fresh gesture');
gesture.observe(null, 'rest', time);
point = sample(.25, .15, 'face:2');
assert.equal(gesture.onBeat(point, .06), 'held', 'Reacquisition does not produce a note');
point = sample(.25, .24, 'face:2');
assert.equal(gesture.onBeat(point, .15), 'held', 'Custom travel is respected');
console.log('PASS · stillness, slow and short gestures, direction, threshold and tracking changes');
