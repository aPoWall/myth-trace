import assert from 'node:assert/strict';
import { chromium } from './qa-browser.mjs';

// A fresh browser context keeps this test's IndexedDB and captures isolated.
const origin = process.env.MYTHTRACE_TEST_ORIGIN || 'http://127.0.0.1:18976';
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] });
try {
  const context = await browser.newContext({ viewport: { width: 920, height: 700 } });
  const page = await context.newPage();
  await page.addInitScript(({webm, missingDuration}) => {
    if (missingDuration) {
      const nativeDuration = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'duration').get;
      Object.defineProperty(HTMLMediaElement.prototype, 'duration', { get() {
        return this.hasAttribute('data-take-player') ? Infinity : nativeDuration.call(this);
      } });
    }
    if (webm) {
      const supported = MediaRecorder.isTypeSupported.bind(MediaRecorder);
      MediaRecorder.isTypeSupported = mime => mime.startsWith('video/webm') && supported(mime);
    }
    navigator.mediaDevices.getUserMedia = async () => { throw new Error('Physical devices are disabled in QA'); };
  }, {webm: process.argv.includes('--webm'), missingDuration: process.argv.includes('--unknown-duration')});
  const openCapture = async () => {
    await page.goto(origin + '/?panel=light');
    await page.locator('[data-score-template]').selectOption('train');
    await page.locator('[data-score-level]').fill('65');
    await page.locator('[data-score-start]').click();
    await page.locator('[data-music-close]').click();
    await page.keyboard.press('l');
    await page.locator('[data-capture-record]').waitFor({ state: 'visible' });
  };
  await openCapture();
  const record = page.locator('[data-capture-record]');
  const rows = page.locator('.capture-take');
  const player = page.locator('[data-take-player]');
  const trim = page.locator('[data-capture-trim]');
  assert.equal(await trim.inputValue(), '0');
  assert.ok(await trim.isDisabled());
  const makeTake = async (sound, expectedCount) => {
    await page.locator('[data-capture-audio]').setChecked(sound);
    if (sound) await trim.selectOption('6');
    await record.click();
    await page.waitForFunction(() => document.querySelector('[data-capture-record]').dataset.recording === 'true');
    assert.ok(await trim.isDisabled());
    const elapsed = () => {
      const match = document.querySelector('[data-capture-status]').textContent.match(/^(\d+)s ·/);
      return match && Number(match[1]);
    };
    await page.waitForFunction(elapsed, null, {timeout: 8000});
    await page.locator('[data-capture-close]').click();
    await page.waitForTimeout(1200);
    await page.keyboard.press('l');
    assert.ok(await page.evaluate(elapsed) >= 2, 'elapsed time resumes from the ongoing take');
    await record.click();
    await page.waitForFunction(n => document.querySelectorAll('.capture-take').length === n, expectedCount);
    await page.waitForFunction(() => !document.querySelector('[data-capture-record]').disabled);
  };
  await makeTake(false, 1);
  await makeTake(true, 2);
  assert.equal(await page.locator('[data-capture-preview]').count(), 2);

  const preview = async index => {
    await rows.nth(index).locator('[data-capture-preview]').click();
    await player.waitFor({ state: 'visible' });
    await page.waitForFunction(() => {
      const v = document.querySelector('[data-take-player]');
      return v && v.readyState >= 1 && v.videoWidth > 0 && v.videoHeight > 0 && !v.error;
    });
    assert.equal(await player.evaluate(v => v.muted), true, 'preview starts muted');
    assert.ok(await player.evaluate(v => v.videoWidth > 0 && v.videoHeight > 0));
    assert.match(await page.locator('[data-take-preview-status]').textContent(), /\d+ × \d+/);
  };
  const playAndSeek = async () => {
    await player.evaluate(v => v.play());
    await page.waitForFunction(() => { const v = document.querySelector('[data-take-player]'); return !v.paused && v.currentTime > .1; });
    await player.evaluate(v => { v.currentTime = 1; });
    await page.waitForFunction(() => { const v = document.querySelector('[data-take-player]'); return !v.seeking && v.currentTime >= .8; });
  };
  await preview(0);
  assert.match(await page.locator('[data-take-preview-status]').textContent(), /silent/);
  if (process.argv.includes('--webm')) {
    assert.match(await rows.nth(0).locator('a').getAttribute('download'), /\.webm$/);
  }
  const seek = page.locator('[data-take-seek]');
  if (process.argv.includes('--unknown-duration')) assert.ok(await seek.isVisible());
  if (await seek.isVisible()) {
    await player.evaluate(v => { v.pause(); v.currentTime = 0; });
    await seek.fill('1');
    await page.waitForFunction(() => document.querySelector('[data-take-player]').currentTime >= .9);
  } else {
    assert.ok(await player.evaluate(v => Number.isFinite(v.duration) && v.seekable.length > 0),
      'native timeline or recorded-duration slider must be available');
  }
  const firstSrc = await player.evaluate(v => v.currentSrc);
  await playAndSeek();
  await preview(1);
  assert.match(await page.locator('[data-take-preview-status]').textContent(), /stage sound · \+6 dB/);
  await player.evaluate(v => { v.muted = false; });
  assert.equal(await player.evaluate(v => v.muted), false);
  assert.notEqual(await player.evaluate(v => v.currentSrc), firstSrc, 'selecting another take changes the source');
  await playAndSeek();
  await page.locator('[data-take-preview-close]').click();
  assert.ok(await player.isHidden() || await player.evaluate(v => v.paused), 'closing preview stops playback');

  assert.equal(await player.getAttribute('src'), null);
  await preview(0);
  await player.focus();
  await page.keyboard.press('x');
  assert.equal(await player.getAttribute('src'), null);
  await openCapture();
  await page.waitForFunction(() => document.querySelectorAll('.capture-take').length === 2);
  await preview(0);
  await playAndSeek();
  // Removing the selected take must not leave the deleted recording playing.
  await rows.nth(0).locator('[data-capture-delete]').click();
  await page.waitForFunction(() => document.querySelectorAll('.capture-take').length === 1);
  assert.ok(await player.isHidden() || await player.evaluate(v => v.paused), 'deleting selected take stops playback');
  await preview(0);
  await player.evaluate(v => v.play());
  await record.click();
  await page.waitForFunction(() => document.querySelector('[data-capture-record]').dataset.recording === 'true');
  assert.ok(await player.isHidden() || await player.evaluate(v => v.paused), 'starting a recording stops preview playback');
  await page.waitForTimeout(800);
  await record.click();
  await page.waitForFunction(() => document.querySelectorAll('.capture-take').length === 2);
  console.log('PASS · muted native previews, playback and seek, selection, close, persistence, deletion and recording cleanup');
} finally {
  await browser.close();
}
