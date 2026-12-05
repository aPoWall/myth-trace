import assert from 'node:assert/strict';
import { CONFIG } from '../config.js';
import { createTrackingEngine, extractFaceFeatures } from '../tracking.js';

const moduleText = `
  export const FilesetResolver = { async forVisionTasks() { return {}; } };
  const points = n => Array.from({ length: n }, (_, i) => ({
    x: .2 + (i % 3) * .01, y: .3, z: 0, visibility: 1, presence: 1,
  }));
  export class HandLandmarker {
    static async createFromOptions() {
      return { detectForVideo(v) {
        globalThis.__sources.push(v);
        return { landmarks: [points(21)], handednesses: [[{ score: .99, categoryName: 'Left' }]] };
      }, close() {} };
    }
  }
  export class PoseLandmarker {
    static async createFromOptions() {
      return { detectForVideo(v) {
        globalThis.__sources.push(v);
        return { landmarks: [points(33)] };
      }, close() {} };
    }
  }
  export class FaceLandmarker {
    static async createFromOptions() {
      return { detectForVideo(v) {
        globalThis.__sources.push(v);
        return { faceLandmarks: [points(478)], faceScores: [.99] };
      }, close() {} };
    }
  }
`;
const bundle = `data:text/javascript,${encodeURIComponent(moduleText)}`;
const config = {
  ...CONFIG,
  tracking: { ...CONFIG.tracking, visionBundle: bundle, wasmRoot: '', objectModel: '' },
};
const video = {
  readyState: 2, videoWidth: 640, videoHeight: 360, srcObject: null,
  async play() {}, pause() {},
};
const listeners = new Map();
const clip = {
  readyState: 2, videoWidth: 640, videoHeight: 360, paused: false, seeking: false, ended: false,
  addEventListener(name, fn) { listeners.set(name, fn); },
  removeEventListener(name, fn) { if (listeners.get(name) === fn) listeners.delete(name); },
};
const mapPoint = point => ({ ...point, x: point.x * .5 + .1, y: point.y * .5 });
const statuses = [];
globalThis.__sources = [];
let acquisitions = 0;
const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { mediaDevices: { async getUserMedia() {
    acquisitions += 1;
    const track = { label: 'test', addEventListener() {}, getSettings() { return {}; }, stop() {} };
    return { getTracks: () => [track], getVideoTracks: () => [track] };
  } } },
});
const engine = createTrackingEngine({ video, config, onStatus: status => statuses.push(status) });
try {
  assert.equal(engine.getFrame().performerSource, 'none');
  const loading = engine.setClipPerformerSource(clip, mapPoint);
  assert.equal(engine.getFrame().performerSource, 'clip');
  await loading;
  let frame = engine.sample(1000);
  assert.equal(acquisitions, 0);
  assert.equal(frame.camera.active, false);
  assert.equal(frame.ready, true);
  assert.ok(statuses.some(status => status.status === 'loading'));
  assert.ok(!statuses.some(status => status.message.startsWith('camera loading')));
  assert.equal(frame.hands.length, 1);
  assert.equal(frame.poses.length, 1);
  assert.equal(frame.faces.length, 1);
  assert.equal(frame.hands[0].landmarks[0].x, .2);
  assert.equal(frame.poses[0].landmarks[0].y, .15);
  assert.ok(Math.abs(frame.faces[0].landmarks[0].x - .205) < 1e-9);
  assert.ok(globalThis.__sources.every(source => source === clip));

  const handId = frame.hands[0].id;
  await engine.setClipPerformerSource(clip, mapPoint);
  assert.equal(engine.getFrame().hands[0]?.id, handId, 'identical source is a no-op');
  clip.paused = true;
  assert.equal(engine.getFrame().performerSource, 'clip');
  listeners.get('pause')?.();
  assert.equal(engine.getFrame().hands.length, 0);
  const pausedCalls = globalThis.__sources.length;
  engine.sample(1100);
  assert.equal(globalThis.__sources.length, pausedCalls, 'paused clip does not run models');
  clip.paused = false;
  frame = engine.sample(1200);
  assert.equal(frame.hands.length, 1);
  clip.seeking = true;
  listeners.get('seeking')?.();
  assert.equal(engine.getFrame().faces.length, 0);
  clip.seeking = false;
  engine.sample(1400);
  await engine.startCamera();
  frame = engine.sample(1600);
  assert.equal(frame.camera.active, true);
  assert.equal(globalThis.__sources.at(-1), clip);
  await engine.setClipPerformerSource(null);
  assert.equal(engine.getFrame().performerSource, 'camera');
  assert.equal(engine.getFrame().hands.length, 0);
  frame = engine.sample(1800);
  assert.equal(globalThis.__sources.at(-1), video);
  assert.equal(frame.hands[0].landmarks[0].x, .8);
  const cameraHandId = frame.hands[0].id;
  await engine.setClipPerformerSource(null);
  assert.equal(engine.getFrame().hands[0]?.id, cameraHandId, 'repeated off preserves camera tracks');
  engine.stopCamera();
  assert.equal(engine.getFrame().performerSource, 'none');
  const stoppedCalls = globalThis.__sources.length;
  engine.sample(2000);
  assert.equal(globalThis.__sources.length, stoppedCalls, 'stopped source does not run models');

  const mesh = Array.from({ length: 478 }, () => ({ x: .5, y: .5, z: 0 }));
  mesh[33] = { x: .3, y: .5, z: 2 };
  mesh[133] = { x: .7, y: .5, z: 0 };
  mesh[159] = { x: .5, y: .4, z: 0 };
  mesh[145] = { x: .5, y: .6, z: 0 };
  mesh[468] = null;
  assert.equal(extractFaceFeatures(mesh, false)['eye.r'].z, .5, 'eye center keeps pre-projection averaging');
} finally {
  engine.destroy();
  delete globalThis.__sources;
  if (original) Object.defineProperty(globalThis, 'navigator', original);
  else delete globalThis.navigator;
}
console.log('clip performer tracking: pass');
