import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const playwrightModule = process.env.PLAYWRIGHT_MODULE;
const base = process.env.BEACON_TEST_URL || 'http://127.0.0.1:8787/';
const visionFixture = `
export const FilesetResolver = { async forVisionTasks() { return {}; } };
export class HandLandmarker { static async createFromOptions() { return { detectForVideo: () => ({ landmarks: [] }) }; } }
export const PoseLandmarker = HandLandmarker;
export class ObjectDetector { static async createFromOptions() { return { detectForVideo: () => ({ detections: [] }) }; } }
export class FaceLandmarker {
  static async createFromOptions() { return { detectForVideo() {
    if (!window.cameraStateFixture.face) return { faceLandmarks: [] };
    const p = (dx, dy) => ({x: .5 + dx, y: .5 + dy, z: 0});
    const mesh = Array.from({length: 478}, () => p(0, 0));
    mesh[234] = p(-.15, 0); mesh[454] = p(.15, 0); mesh[10] = p(0, -.18); mesh[152] = p(0, .18);
    mesh[13] = p(0, .075); mesh[14] = p(0, .085);
    for (const [outer,inner,upper,lower,iris,dx] of [[33,133,159,145,468,-.07],[263,362,386,374,473,.07]]) {
      mesh[outer] = p(dx-.025,-.06); mesh[inner] = p(dx+.025,-.06);
      mesh[upper] = p(dx,-.07); mesh[lower] = p(dx,-.05); mesh[iris] = p(dx,-.06);
    }
    return {faceLandmarks: [mesh], faceScores: [.95]};
  } }; }
}
`;

test('Beacon reports a failed selected camera, retries it explicitly, and distinguishes live and stopped', {
  skip: !playwrightModule && 'set PLAYWRIGHT_MODULE to the installed Playwright entry point', timeout: 90000,
}, async () => {
  const { chromium } = await import(pathToFileURL(playwrightModule));
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--mute-audio'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 720 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/vendor/mediapipe/vision_bundle.mjs', route => route.fulfill({ contentType: 'text/javascript', body: visionFixture }));
    await page.addInitScript(() => {
      localStorage.setItem('mythtrace.camera.selection.v1', 'fixture-external-camera');
      const f = window.cameraStateFixture = { face: false, requests: [], forbidden: 0 };
      navigator.mediaDevices.enumerateDevices = async () => [{kind: 'videoinput', deviceId: 'fixture-external-camera', label: 'Fixture External Camera', groupId: 'fixture'}];
      const reject = async () => { f.forbidden++; throw new Error('device disabled for test'); };
      navigator.mediaDevices.getDisplayMedia = reject;
      navigator.requestMIDIAccess = reject;
      navigator.mediaDevices.getUserMedia = async constraints => {
        if (constraints.audio || !constraints.video) return reject();
        f.requests.push(structuredClone(constraints));
        if (f.requests.length === 1) throw new DOMException('fixture camera unavailable', 'NotReadableError');
        const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 360;
        const context = canvas.getContext('2d');
        const draw = () => context.fillRect(0, 0, canvas.width, canvas.height);
        draw(); setInterval(draw, 33);
        const stream = canvas.captureStream(30);
        f.track = stream.getVideoTracks()[0];
        const settings = f.track.getSettings.bind(f.track);
        f.track.getSettings = () => ({ ...settings(), deviceId: 'fixture-external-camera' });
        return stream;
      };
    });
    await page.goto(new URL('?beacon=1', base).href);
    await page.locator('#entry[data-stage-ready="true"]').waitFor({ state: 'attached' });
    await page.locator('#enter').click();
    const hud = page.locator('#mt-aside-beacon-live');
    const marker = page.locator('#mt-beacon-face');
    const status = hud.locator('[data-face-status]');
    const retry = hud.locator('[data-camera-retry]');
    const echo = hud.locator('[data-face-echo]');
    assert.equal(await page.evaluate(() => cameraStateFixture.requests.length), 0);
    await page.keyboard.press('c');
    await page.waitForFunction(() => cameraStateFixture.requests.length === 1);
    await echo.click();
    assert.equal(await echo.getAttribute('aria-pressed'), 'true');
    const waitState = async state => {
      try { await page.waitForFunction(state => window.mythTraceStage?.readCameraState?.().state === state, state, {timeout: 10000}); }
      catch (error) { console.error('camera diagnostics', await page.evaluate(() => { const v = document.querySelector('#camera'), t = v.srcObject?.getVideoTracks?.()[0]; return {state: window.mythTraceStage?.readCameraState?.(), requests: cameraStateFixture.requests, track: t && {readyState: t.readyState, enabled: t.enabled, muted: t.muted}, video: {readyState: v.readyState, paused: v.paused, ended: v.ended, width: v.videoWidth, height: v.videoHeight, currentTime: v.currentTime, decoded: v.getVideoPlaybackQuality?.().totalVideoFrames}, status: document.querySelector('#stage-live-status')?.textContent}; })); throw error; }
    };
    await waitState('unavailable');
    await retry.waitFor({state: 'visible', timeout: 5000});
    await page.waitForFunction(() => document.querySelector('#mt-aside-beacon-live')?.shadowRoot?.querySelector('[data-face-status]')?.textContent.includes('Нет видеопотока'));
    await marker.waitFor({state: 'hidden'});
    assert.equal((await retry.textContent()).trim(), 'Retry');
    await page.waitForTimeout(800);
    assert.equal(await page.evaluate(() => cameraStateFixture.requests.length), 1, 'failure does not trigger an automatic retry');
    await retry.click();
    await waitState('live');
    await page.waitForFunction(() => document.querySelector('#mt-aside-beacon-live')?.shadowRoot?.querySelector('[data-face-status]')?.textContent === 'Жду лицо в кадре');
    await marker.waitFor({state: 'hidden'});
    await retry.waitFor({state: 'hidden'});
    assert.equal(await echo.getAttribute('aria-pressed'), 'true');
    await page.evaluate(() => { cameraStateFixture.face = true; });
    await marker.waitFor({state: 'visible', timeout: 12000});
    assert.equal(await echo.getAttribute('aria-pressed'), 'true');
    const requests = await page.evaluate(() => cameraStateFixture.requests);
    assert.equal(requests.length, 2);
    assert.deepEqual(requests.map(request => request.video.deviceId), [{exact: 'fixture-external-camera'}, {exact: 'fixture-external-camera'}]);
    await page.evaluate(() => { cameraStateFixture.track.stop(); cameraStateFixture.track.dispatchEvent(new Event('ended')); });
    await waitState('unavailable');
    await marker.waitFor({state: 'hidden'});
    await retry.waitFor({state: 'visible'});
    assert.equal(await echo.getAttribute('aria-pressed'), 'true', 'echo survives unexpected track loss');
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => cameraStateFixture.requests.length), 2, 'track loss does not retry');
    await retry.click();
    await waitState('live');
    await marker.waitFor({state: 'visible', timeout: 12000});
    assert.equal(await echo.getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('c');
    await waitState('stopped');
    await marker.waitFor({state: 'hidden'});
    await retry.waitFor({state: 'hidden'});
    await page.waitForFunction(() => document.querySelector('#mt-aside-beacon-live')?.shadowRoot?.querySelector('[data-face-status]')?.textContent.includes('Камера остановлена'));
    await page.waitForTimeout(1000);
    assert.equal(await page.evaluate(() => cameraStateFixture.requests.length), 3, 'stop does not retry');
    assert.equal(await page.evaluate(() => cameraStateFixture.forbidden), 0);
    await page.reload();
    await page.locator('#entry[data-stage-ready="true"]').waitFor({ state: 'attached' });
    await page.locator('#enter').click();
    assert.equal(await echo.getAttribute('aria-pressed'), 'true', 'echo preference survives reload');
    await waitState('stopped');
    await retry.waitFor({state: 'hidden'});
    await page.waitForTimeout(800);
    assert.equal(await page.evaluate(() => cameraStateFixture.requests.length), 0, 'reload after stop does not request camera');
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
