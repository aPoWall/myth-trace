import assert from 'node:assert/strict';
import { chromium } from './qa-browser.mjs';

const origin = process.env.MYTHTRACE_TEST_ORIGIN || 'http://localhost:8787';
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--mute-audio'] });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.testDeviceRequests = 0;
    navigator.mediaDevices.getUserMedia = async () => {
      window.testDeviceRequests++;
      throw new DOMException('Test devices are off', 'NotAllowedError');
    };
  });
  const home = page.locator('#entry');
  const homeButton = page.locator('[data-home-open]');
  const resume = page.locator('[data-home-resume]');
  const tool = id => home.locator('[data-home-tool="' + id + '"]');
  await page.goto(origin);
  await home.waitFor();
  await tool('voice-loop').focus();
  await page.keyboard.press('Enter');
  await page.locator('#voice-looper').waitFor();
  assert.match(await page.title(), /Voice Loop/);
  const title = await page.title();
  await homeButton.click();
  await resume.waitFor();
  await resume.click();
  assert.equal(await page.title(), title);
  await page.locator('#voice-looper').waitFor();
  await homeButton.click();
  await tool('capture').click();
  await page.locator('#capture-console').waitFor();
  assert.equal(await page.locator('#voice-looper').isHidden(), true);
  await page.locator('[data-score-record]').click();
  await homeButton.click();
  assert.equal(await page.locator('#capture-console').getAttribute('data-score-recording'), 'true');
  await resume.click();
  await page.locator('[data-score-stop]').click();
  await homeButton.click();
  await tool('setup').click();
  await page.locator('#instrument-setup').waitFor();
  await homeButton.click();
  await tool('beacon').click();
  await page.locator('#mt-aside-beacon-live').waitFor({state:'attached'});
  assert.equal(await page.locator('[data-beacon-companion-toggle]').getAttribute('aria-pressed'), 'true');
  await homeButton.click();
  await page.keyboard.press('Escape');
  await resume.waitFor({state:'hidden'});
  await page.setViewportSize({width:390,height:844});
  await homeButton.click();
  await tool('voice-loop').scrollIntoViewIfNeeded();
  await tool('voice-loop').click();
  await page.locator('#voice-looper').waitFor();
  assert.equal(await page.evaluate(()=>window.testDeviceRequests),0);
  assert.deepEqual(errors,[]);
  console.log('Home, keyboard, voice, capture continuity, sources, Beacon and mobile routes passed without a media grant.');
} finally {
  await browser.close();
}
