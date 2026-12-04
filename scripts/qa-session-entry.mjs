import assert from 'node:assert/strict';
import { chromium } from './qa-browser.mjs';

// This suite runs against the public edition with virtual hardware.
const origin = process.env.MYTHTRACE_TEST_ORIGIN || 'http://localhost:8000';
const browser = await chromium.launch({channel: 'chrome', headless: true, args: ['--use-fake-device-for-media-stream', '--mute-audio']});
try {
  for (const route of ['default', 'enter', 'pointer', 'frame', 'beacon', 'update']) {
    const context = await browser.newContext({permissions: ['camera'], viewport: {width: 390, height: 610}});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      window.mediaRequests = [];
      navigator.mediaDevices.getUserMedia = constraints => {
        window.mediaRequests.push({audio: Boolean(constraints.audio), video: Boolean(constraints.video)});
        return open(constraints);
      };
    });
    if (route === 'update') {
      await page.route('**/edition.json*', intercept => intercept.fulfill({ json: {ok: true, stamp: 'qa-next'} }));
    }
    const query = {default:'', enter:'?home=1', pointer:'?home=1', frame:'?panel=frame', beacon:'?home=1&beacon=1', update:'?panel=voice-loop'}[route];
    await page.goto(origin + '/' + query);
    await page.waitForSelector('#entry[data-stage-ready="true"]', {state:'attached'});
    if (route === 'enter') {
      await page.locator('body').press('Enter');
    }
    if (route === 'default' || route === 'enter') {
      await page.waitForFunction(() => document.querySelector('[data-camera-action-label]').textContent.includes('live'));
      assert.deepEqual(await page.evaluate(() => window.mediaRequests), [{video: true, audio: false}]);
      if (route === 'default') {
        await page.locator('#enter').click();
        await page.waitForFunction(() => document.querySelector('[data-camera-action-label]').textContent === 'camera');
        await page.reload();
        await page.waitForSelector('#entry[data-stage-ready="true"]', {state:'attached'});
        assert.deepEqual(await page.evaluate(() => window.mediaRequests), []);
      }
    }
    if (route === 'beacon') {
      await page.locator('#mt-aside-beacon-live').waitFor({state: 'attached'});
      await page.locator('[data-home-tool="voice-loop"]').click();
      await page.locator('#voice-looper').waitFor();
      assert.deepEqual(await page.evaluate(() => window.mediaRequests), []);
    }
    if (route === 'pointer') await page.locator('#enter').click();
    if (route === 'frame') await page.locator('#frame-console').waitFor();
    if (route === 'update') {
      await page.locator('#voice-looper').waitFor();
      const latest = page.getByRole('link', {name:'Open latest'});
      await latest.waitFor();
      assert.match(await latest.getAttribute('href'), /home=1&build=qa-next/);
      assert.equal(await latest.getAttribute('target'), '_blank');
      assert.ok(await latest.evaluate(node => {
        const rect = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      }), 'the update must be reachable over the loop panel');
      await page.locator('#defer-update').click();
      await page.locator('#update-notice').waitFor({state:'hidden'});
      await page.locator('#voice-looper').waitFor();
    }
    if (['frame','pointer','update'].includes(route)) assert.deepEqual(await page.evaluate(() => window.mediaRequests), []);
    assert.deepEqual(errors, []);
    console.log(route, 'passed');
    await context.close();
  }
} finally { await browser.close(); }
