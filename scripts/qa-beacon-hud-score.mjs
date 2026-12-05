import assert from 'node:assert/strict';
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
  await page.goto(origin + '/?beacon=1&panel=setups&template=quiet-return');
  await page.locator('[data-setup-play]').click();
  await page.locator('#music-console').waitFor({ state: 'hidden' });
  const host = page.locator('#mt-aside-beacon-live');
  await host.waitFor({ state: 'attached' });
  assert.equal(await host.evaluate((n) => !!n.shadowRoot), true, 'Beacon exposes open shadow root');
  const toggle = host.locator('[data-hud-score-toggle]'),
    status = host.locator('[data-hud-score-status]'),
    reply = host.locator('[data-hud-score-reply]');
  await toggle.waitFor({ state: 'visible' });
  await page.waitForFunction(
    () =>
      document
        .querySelector('#mt-aside-beacon-live')
        ?.shadowRoot?.querySelector('[data-hud-score-toggle]')
        ?.getAttribute('aria-pressed') === 'true',
  );
  assert.match(await status.textContent(), /Low tide/i);
  assert.match(await status.textContent(), /52/);
  assert.equal(await page.locator('[data-frame-strings]').getAttribute('aria-pressed'), 'true');
  // Passive HUD refresh must not invoke the explicit observer or open its panel.
  const observePanel = page.locator('#stage-link');
  assert.equal(await observePanel.isHidden(), true);
  const initialObserve = await observePanel.locator('output').textContent();
  await page.waitForTimeout(1400);
  assert.equal(await observePanel.isHidden(), true);
  assert.equal(await observePanel.locator('output').textContent(), initialObserve);
  await page.mouse.move(100, 240);
  await page.mouse.down();
  for (let i = 1; i <= 16; i++) {
    await page.mouse.move(100, 240 + (190 * i) / 16);
    await page.waitForTimeout(45);
  }
  await page.mouse.up();
  await page.waitForFunction(
    () =>
      /E♭3/i.test(
        document.querySelector('#mt-aside-beacon-live')?.shadowRoot?.querySelector('[data-hud-score-reply]')
          ?.textContent || '',
      ),
    null,
    { timeout: 5000 },
  );
  const actualReply = await reply.textContent();
  assert.match(actualReply, /E♭3/i);
  assert.match(actualReply, /B♭3/);
  if (process.env.MYTHTRACE_HUD_SCREENSHOT)
    await page.screenshot({ path: process.env.MYTHTRACE_HUD_SCREENSHOT });
  await toggle.click();
  await page.waitForFunction(
    () => document.querySelector('[data-score-start]').getAttribute('aria-pressed') === 'false',
  );
  assert.equal(await reply.textContent(), '', 'stopping clears the previous answer');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(
    await page.locator('[data-frame-strings]').getAttribute('aria-pressed'),
    'true',
    'stopping Beacon leaves strings active',
  );
  await toggle.click();
  await page.waitForFunction(
    () => document.querySelector('[data-score-start]').getAttribute('aria-pressed') === 'true',
  );
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('x'); // Transport still has focus.
  await page.waitForFunction(
    () =>
      document
        .querySelector('#mt-aside-beacon-live')
        ?.shadowRoot?.querySelector('[data-hud-score-toggle]')
        ?.getAttribute('aria-pressed') === 'false',
  );
  assert.equal(await page.locator('[data-frame-strings]').getAttribute('aria-pressed'), 'false');
  await page.keyboard.press('i');
  await page.locator('[data-score-start]').click();
  await page.waitForFunction(
    () =>
      document
        .querySelector('#mt-aside-beacon-live')
        ?.shadowRoot?.querySelector('[data-hud-score-toggle]')
        ?.getAttribute('aria-pressed') === 'true',
  );
  await page.locator('[data-music-close]').click();
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [name, node] of [
    ['host', host],
    ['toggle', toggle],
    ['status', status],
    ['reply', reply],
  ]) {
    const box = await node.boundingBox();
    assert.ok(box && box.x >= -1 && box.x + box.width <= 391, `${name} overflows 390px`);
  }
  assert.equal(await observePanel.isHidden(), true);
  assert.equal(await observePanel.locator('output').textContent(), initialObserve);
  const fold = host.locator('#fold');
  await fold.click();
  assert.equal(await toggle.isVisible(), false);
  await fold.click();
  await toggle.waitFor({ state: 'visible' });
  assert.deepEqual(await page.evaluate(() => window.qaDevices), []);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      result: 'PASS',
      status: await status.textContent(),
      reply: actualReply,
      mobile: 390,
      devices: 0,
      observerPanelUnchanged: true,
    }),
  );
} finally {
  await browser.close();
}
