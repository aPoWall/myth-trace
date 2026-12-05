import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const playwrightModule = process.env.PLAYWRIGHT_MODULE;
const base = process.env.BEACON_TEST_URL || 'http://127.0.0.1:8787/';
const visionFixture = `
export const FilesetResolver = { async forVisionTasks() { return {}; } };
export class HandLandmarker {
  static async createFromOptions() { return { detectForVideo() {
    const f = window.autoFocusTest;
    if (!f.hand) return { landmarks: [], handednesses: [] };
    const x = .35 + Math.sin(performance.now() / 190) * .10, y = .20;
    const p = (dx, dy) => ({x: x + dx, y: y + dy, z: 0});
    const hand = Array.from({length: 21}, (_, i) => p((i % 5 - 2) * .016, -.02 - Math.floor(i / 5) * .018));
    hand[0] = p(0, .06); hand[5] = p(-.035, 0); hand[9] = p(0, -.01);
    hand[13] = p(.025, 0); hand[17] = p(.045, .01); hand[8] = p(-.04, -.11);
    return { landmarks: [hand], handednesses: [[{ categoryName: 'Right', score: .99 }]] };
  } }; }
}
export class PoseLandmarker { static async createFromOptions() { return { detectForVideo: () => ({ landmarks: [] }) }; } }
export class ObjectDetector { static async createFromOptions() { return { detectForVideo: () => ({ detections: [] }) }; } }
export class FaceLandmarker {
  static async createFromOptions() { return { detectForVideo() {
    if (!window.autoFocusTest.face) return { faceLandmarks: [] };
    const p = (dx, dy) => ({ x: .5 + dx, y: .5 + dy, z: 0 });
    const mesh = Array.from({length: 478}, () => p(0, 0));
    mesh[234] = p(-.15, 0); mesh[454] = p(.15, 0); mesh[10] = p(0, -.18); mesh[152] = p(0, .18);
    mesh[13] = p(0, .075); mesh[14] = p(0, .085);
    for (const [outer, inner, upper, lower, iris, dx] of [[33,133,159,145,468,-.07],[263,362,386,374,473,.07]]) {
      mesh[outer] = p(dx-.025,-.06); mesh[inner] = p(dx+.025,-.06);
      mesh[upper] = p(dx,-.07); mesh[lower] = p(dx,-.05); mesh[iris] = p(dx,-.06);
    }
    return { faceLandmarks: [mesh], faceScores: [.95] };
  } }; }
}
`;

test('Beacon auto focus follows measured stage anchors, clears on loss and exits manually', {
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
      const f = window.autoFocusTest = { face: true, hand: false, camera: 0, forbidden: 0 };
      const reject = async () => { f.forbidden++; throw new Error('device disabled in test'); };
      navigator.mediaDevices.getDisplayMedia = reject;
      navigator.requestMIDIAccess = reject;
      navigator.mediaDevices.getUserMedia = async constraints => {
        if (constraints.audio || !constraints.video) return reject();
        f.camera++;
        const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 360;
        const ctx = canvas.getContext('2d');
        const draw = () => ctx.fillRect(0, 0, canvas.width, canvas.height);
        draw(); setInterval(draw, 33);
        return canvas.captureStream(30);
      };
    });
    await page.goto(new URL('?beacon=1', base).href);
    await page.locator('#entry[data-stage-ready="true"]').waitFor({ state: 'attached' });
    await page.locator('#enter').click();
    const hud = page.locator('#mt-aside-beacon-live');
    const mode = hud.locator('[data-agent-mode]');
    const marker = page.locator('#mt-beacon-auto');
    const status = hud.locator('[data-auto-status]');
    await mode.selectOption('auto');
    await marker.waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => [autoFocusTest.camera, autoFocusTest.forbidden]), [0, 0]);
    await page.keyboard.press('c');
    const target = async pattern => {
      await page.waitForFunction(pattern => {
        const node = document.querySelector('#mt-beacon-auto');
        return node && getComputedStyle(node).display !== 'none' && new RegExp(pattern).test(node.dataset.target || '');
      }, pattern.source, { timeout: 12000 });
      assert.ok((await status.textContent()).trim(), 'status explains the selected target');
    };
    await target(/^nose$/);
    await page.waitForTimeout(1400);
    assert.equal(await marker.getAttribute('data-target'), 'nose', 'still face remains selected beyond hold');
    await page.evaluate(() => { autoFocusTest.hand = true; });
    await target(/^(palm|tip)\.r$/);
    // Observe the actual loss paint in-page. Two separate automation calls can span
    // the entire reacquisition grace period when a busy browser yields to the tracker.
    const hiddenOnLoss = await page.evaluate(() => new Promise(resolve => {
      const node = document.querySelector('#mt-beacon-auto');
      const observer = new MutationObserver(() => {
        if (window.mythTraceStage.readFocusAnchors().some(a => a.source === 'hand')) return;
        observer.disconnect();
        clearTimeout(timeout);
        resolve(!node.dataset.target && getComputedStyle(node).display === 'none');
      });
      const timeout = setTimeout(() => { observer.disconnect(); resolve(false); }, 5000);
      observer.observe(node, {attributes:true});
      autoFocusTest.hand = false;
    }));
    assert.equal(hiddenOnLoss, true, 'first loss paint hides the measured hand');
    await page.evaluate(() => { autoFocusTest.hand = true; });
    await target(/^(palm|tip)\.r$/);
    await page.evaluate(() => { autoFocusTest.hand = false; autoFocusTest.face = false; });
    await marker.waitFor({ state: 'hidden', timeout: 3000 });
    await page.mouse.move(300, 240);
    await page.waitForTimeout(1400);
    assert.equal(await marker.isVisible(), false, 'no target is fabricated from the cursor when all measurements are lost');
    await page.evaluate(() => { autoFocusTest.face = true; });
    await target(/^nose$/);
    await mode.selectOption('face');
    await marker.waitFor({ state: 'hidden' });
    await page.locator('#mt-beacon-face').waitFor({ state: 'visible', timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => [autoFocusTest.camera, autoFocusTest.forbidden]), [1, 0]);
    await mode.selectOption('pointer');
    await page.mouse.move(301, 241);
    await target(/^pointer$/);
    assert.equal(await marker.getAttribute('data-source'),'pointer');
    await mode.selectOption('face');
    await marker.waitFor({state:'hidden'});
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
