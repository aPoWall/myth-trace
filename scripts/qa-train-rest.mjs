import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from './qa-browser.mjs';
const origin = (process.env.MYTHTRACE_TEST_ORIGIN || 'http://127.0.0.1:18976').replace(/\/$/, '');
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-angle=metal', '--mute-audio', '--autoplay-policy=no-user-gesture-required'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 760 } }),
    errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    window.qaDevices = [];
    navigator.mediaDevices.getUserMedia = async (c) => {
      window.qaDevices.push(c);
      throw new DOMException('No test devices', 'NotFoundError');
    };
  });
  await page.goto(origin + '/?panel=light');
  const control = page.locator('[data-score-train-rest]');
  assert.equal(await control.count(), 1, 'Night train offers tracking rest policy');
  await page.locator('[data-score-template]').selectOption('train');
  assert.equal(await control.isVisible(), true);
  assert.equal(await control.inputValue(), 'pulse');
  await control.selectOption('wait');
  await page.goto(origin + '/?panel=light');
  await page.reload();
  assert.equal(await control.inputValue(), 'wait', 'preference survives reload');
  await page.locator('[data-score-template]').selectOption('portrait');
  assert.equal(await control.isVisible(), false);
  await page.locator('[data-score-template]').selectOption('train');
  assert.equal(await control.inputValue(), 'wait');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('[data-geometry-export]').evaluate((n) => n.click()),
  ]);
  const preset = JSON.parse(await readFile(await download.path(), 'utf8'));
  assert.equal(preset.beaconScore.trainRest, 'wait');
  const old = structuredClone(preset);
  delete old.beaconScore.trainRest;
  const input = page.locator('[data-geometry-file]');
  await input.setInputFiles({
    name: 'old.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(old)),
  });
  await page.waitForFunction(() => document.querySelector('[data-score-train-rest]').value === 'pulse');
  await control.selectOption('wait');
  const invalid = structuredClone(preset);
  invalid.beaconScore.trainRest = 'bad';
  invalid.beaconScore.bpm = 77;
  invalid.palette = 'ember';
  const palette = await page.locator('[data-geometry-palette]').inputValue();
  await input.setInputFiles({
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(invalid)),
  });
  await page.waitForFunction(() =>
    /Could not open/i.test(document.querySelector('[data-sotnik-status]').textContent),
  );
  assert.equal(await control.inputValue(), 'wait');
  assert.notEqual(await page.locator('[data-score-tempo]').inputValue(), '77');
  assert.equal(await page.locator('[data-geometry-palette]').inputValue(), palette);
  const result = await page.evaluate(async () => {
    const { bindBeaconScore } = await import('./beacon-score.js');
    let t = 10000;
    Object.defineProperty(performance, 'now', { configurable: true, value: () => t });
    const ctx = new Proxy({}, { get: () => () => {}, set: () => true });
    async function harness(policy) {
      const panel = document.querySelector('#music-console').cloneNode(true);
      document.body.append(panel);
      panel.querySelector('[data-score-template]').value = 'train';
      const sounds = [];
      const param = () => ({
        value: 0,
        cancelScheduledValues() {},
        cancelAndHoldAtTime() {},
        setTargetAtTime() {},
        setValueAtTime() {},
        linearRampToValueAtTime() {},
        exponentialRampToValueAtTime() {},
      });
      const audio = {
        get currentTime() {
          return t / 1000;
        },
        createGain() {
          return {
            context: audio,
            gain: param(),
            connect() {
              return this;
            },
            disconnect() {},
          };
        },
        createOscillator() {
          const v = {
            frequency: param(),
            connect(target) {
              return target;
            },
            disconnect() {},
            start(when) {
              sounds.push({ time: t, frequency: v.frequency.value, when });
            },
            stop() {},
          };
          return v;
        },
      };
      const out = audio.createGain();
      const score = bindBeaconScore({
        panel,
        toggle: document.createElement('button'),
        session: {
          async getOutputDestination() {
            return out;
          },
        },
        storage: {
          getItem() {
            return null;
          },
          setItem() {},
        },
        announce() {},
        stringIsActive: () => true,
        readGeometry() {
          return null;
        },
      });
      const setting = panel.querySelector('[data-score-train-rest]');
      setting.value = policy;
      setting.dispatchEvent(new Event('change'));
      await score.start();
      function frame({
        x = 0.3,
        id = 'hand1',
        present = false,
        pointer = null,
        dt = 100,
        camera = true,
        age = 0,
      } = {}) {
        t += dt;
        const hand = { id, palm: { x, y: 0.5 }, score: 0.95, lastSeen: t - age, stale: false };
        score.update(
          ctx,
          t,
          { camera: { active: camera }, hands: present ? [hand] : [], faces: [], poses: [] },
          pointer,
          1200,
          760,
        );
      }
      function run(n, opts = {}) {
        for (let i = 0; i < n; i++) frame(opts);
      }
      function move(id = 'hand1') {
        for (let i = 0; i < 8; i++) frame({ present: true, id, x: 0.3 + 0.03 * i });
        run(15, { present: true, id, x: 0.51 });
      }
      function close() {
        score.stop();
        panel.remove();
      }
      return { panel, score, sounds, setting, frame, run, move, close };
    }
    const pulse = await harness('pulse');
    pulse.run(40);
    const defaultIdle = pulse.sounds.length;
    pulse.close();
    const wait = await harness('wait');
    wait.run(40);
    const idle = wait.sounds.length;
    wait.run(30, { present: true });
    const acquisition = wait.sounds.length;
    const waitingStatus = wait.panel.querySelector('[data-beacon-score-status]').textContent;
    const waitingSnapshot = wait.score.snapshot().trainWaiting;
    for (let i = 0; i < 8; i++) wait.frame({ present: true, camera: false, x: 0.3 + 0.03 * i });
    wait.run(20, { present: true, camera: false, x: 0.51 });
    const noCamera = wait.sounds.length;
    wait.move();
    const moving = wait.sounds.length;
    const movingWaiting = wait.score.snapshot().trainWaiting;
    wait.run(30, { present: true, age: 500 });
    const lost = wait.sounds.length;
    const lostWaiting = wait.score.snapshot().trainWaiting;
    wait.run(30, { present: true });
    const reacquired = wait.sounds.length;
    wait.move();
    const resumed = wait.sounds.length;
    wait.run(10, { present: true, id: 'new' });
    const swapped = wait.sounds.length;
    wait.run(20, { present: true, id: 'new' });
    const swapStill = wait.sounds.length;
    wait.score.stop();
    await wait.score.start();
    wait.run(30, { present: true });
    const restart = wait.sounds.length;
    // Manual string playing is independent from whether Beacon follows it.
    wait.panel.querySelector('[data-score-follow-strings]').checked = false;
    wait.panel.querySelector('[data-score-follow-strings]').dispatchEvent(new Event('change'));
    wait.score.stringPlayed({ midi: 48, velocity: 1 }, 'C3', 'Frame Strings', { x: 0.3, y: 0.4 });
    wait.run(30, { present: true });
    const unfollowed = wait.sounds.length;
    wait.panel.querySelector('[data-score-follow-strings]').checked = true;
    wait.panel.querySelector('[data-score-follow-strings]').dispatchEvent(new Event('change'));
    wait.score.stringPlayed({ midi: 48, velocity: 1 }, 'C3', 'Frame Strings', { x: 0.3, y: 0.4 });
    wait.run(60, { present: true });
    const played = wait.sounds.length;
    const resumedAfterString = wait.sounds
      .slice(unfollowed)
      .filter((n) => Math.abs(n.frequency - 65.406) > 1).length;
    const old = { version: 1, ...wait.score.preferences() };
    delete old.trainRest;
    wait.score.restorePreferences(old);
    const legacy = wait.score.preferences().trainRest;
    const bad = { ...old, trainRest: 'bad', bpm: 77 };
    let rejected = false;
    try {
      wait.score.restorePreferences(bad);
    } catch {
      rejected = true;
    }
    const afterInvalid = wait.score.preferences();
    const status = wait.panel.querySelector('[data-beacon-score-status]').textContent;
    wait.close();
    const pointer = await harness('wait');
    pointer.run(30);
    for (let i = 0; i < 8; i++) pointer.frame({ pointer: { x: 0.3 + 0.03 * i, y: 0.5, down: true } });
    pointer.run(15, { pointer: { x: 0.51, y: 0.5, down: true } });
    const pointerPlayed = pointer.sounds.length;
    pointer.run(30);
    const pointerLost = pointer.sounds.length;
    const choose = pointer.panel.querySelector('[data-score-template]');
    choose.value = 'portrait';
    choose.dispatchEvent(new Event('change'));
    choose.value = 'train';
    choose.dispatchEvent(new Event('change'));
    pointer.run(30, { present: true });
    const afterSwitch = pointer.sounds.length;
    const switchWaiting = pointer.score.snapshot().trainWaiting;
    pointer.close();
    return {
      pointerPlayed,
      pointerLost,
      afterSwitch,
      switchWaiting,
      defaultIdle,
      idle,
      acquisition,
      waitingStatus,
      waitingSnapshot,
      noCamera,
      moving,
      movingWaiting,
      lost,
      lostWaiting,
      reacquired,
      resumed,
      swapped,
      swapStill,
      restart,
      unfollowed,
      played,
      resumedAfterString,
      legacy,
      rejected,
      afterInvalid,
      status,
    };
  });
  assert.ok(result.defaultIdle > 0, 'default Night train keeps its pulse');
  assert.match(result.waitingStatus, /waiting for movement/i);
  assert.equal(result.waitingSnapshot, true);
  assert.equal(result.noCamera, 0, 'camera off cannot trigger a reply');
  assert.equal(result.idle, 0, 'wait mode is silent before an actor');
  assert.equal(result.acquisition, 0, 'acquiring a stationary actor stays silent');
  assert.equal(result.movingWaiting, false);
  assert.equal(result.lostWaiting, true);
  assert.ok(result.pointerPlayed > 0, 'pointer drag can restart pulse');
  assert.equal(result.pointerLost, result.pointerPlayed);
  assert.equal(result.afterSwitch, result.pointerLost);
  assert.equal(result.switchWaiting, true);
  assert.ok(result.moving > 0, 'directed movement resumes the score');
  assert.equal(result.lost, result.moving, 'loss pauses the pulse');
  assert.equal(result.reacquired, result.lost, 'stationary reacquisition does not restart');
  assert.ok(result.resumed > result.reacquired, 'new movement restarts the pulse');
  assert.equal(result.swapStill, result.swapped, 'new identity without movement stays quiet');
  assert.equal(result.restart, result.swapStill, 'restart with a stationary actor stays quiet');
  assert.equal(result.unfollowed, result.restart, 'Follow strings off must not wake Beacon');
  assert.ok(
    result.played > result.unfollowed && result.resumedAfterString > 0,
    'a followed string attack restarts the pulse, beyond its own echo',
  );
  assert.equal(result.legacy, 'pulse');
  assert.ok(result.rejected);
  assert.equal(result.afterInvalid.trainRest, 'pulse');
  assert.notEqual(result.afterInvalid.bpm, 77);
  assert.deepEqual(await page.evaluate(() => window.qaDevices), []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ result: 'PASS', ...result }));
} finally {
  await browser.close();
}
