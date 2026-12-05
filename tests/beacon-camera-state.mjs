import assert from 'node:assert/strict';
import test from 'node:test';
import {createCameraStateReader} from '../beacon-camera-state.js';

test('a live track must deliver frames, and a stalled clock loses live status', t => {
  let now = 0, decoded = 0;
  t.mock.method(performance, 'now', () => now);
  const track = {readyState:'live', enabled:true, muted:false};
  const source = {camera:{active:false}, pending:false, manualStop:false, preview:false};
  const video = {srcObject:null, readyState:0, paused:true, videoWidth:0, videoHeight:0,
    getVideoPlaybackQuality: () => ({totalVideoFrames:decoded})};
  const read = createCameraStateReader(video, () => source);
  assert.equal(read().state,'unavailable');
  source.pending = true;
  assert.equal(read().state,'starting');
  Object.assign(video,{srcObject:{getVideoTracks:()=>[track]},readyState:4,paused:false,videoWidth:640,videoHeight:360});
  source.camera.active = true;
  source.pending = false;
  assert.equal(read().state,'starting');
  now += 2000;
  assert.equal(read().state,'unavailable');
  now += 100;
  decoded++;
  assert.equal(read().state,'live');
  now += 2000;
  assert.equal(read().state,'unavailable');
  decoded++;
  assert.equal(read().state,'live');
  track.readyState = 'ended';
  assert.equal(read().state,'unavailable');
  source.manualStop = true;
  assert.equal(read().state,'stopped');
});
