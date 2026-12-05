import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const playwrightModule = process.env.PLAYWRIGHT_MODULE;
const base = process.env.BEACON_TEST_URL || 'http://127.0.0.1:8787/';
const skip = !playwrightModule && 'set PLAYWRIGHT_MODULE to the installed Playwright entry point';

test('Beacon Live opts in, persists across reload, and releases its running overlay when switched off', { skip }, async () => {
  const { chromium } = await import(pathToFileURL(playwrightModule));
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--mute-audio'] });
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  const page = await context.newPage();
  await page.addInitScript(() => {
    window.deviceRequestCount = 0;
    for (const method of ['getUserMedia', 'getDisplayMedia']) {
      if (navigator.mediaDevices) navigator.mediaDevices[method] = async () => { window.deviceRequestCount++; throw new Error('device request'); };
    }
    navigator.requestMIDIAccess = async () => { window.deviceRequestCount++; throw new Error('MIDI request'); };
  });
  const beacon = page.locator('#mt-aside-beacon-live');
  const control = page.locator('[data-beacon-companion-toggle]');
  const checkNoStageStart = async () => assert.deepEqual(await page.evaluate(() => ({
    devices: window.deviceRequestCount, entryHidden: document.querySelector('#entry').hidden,
  })), { devices: 0, entryHidden: false });

  try {
    await page.goto(base);
    assert.equal(await beacon.count(), 0);
    await page.locator('[data-action="advanced"]').dispatchEvent('click');
    await control.waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await control.getAttribute('aria-pressed'), 'false');
    await control.dispatchEvent('click');
    await beacon.waitFor();
    assert.equal(await control.getAttribute('aria-pressed'), 'true');
    assert.equal(await beacon.getAttribute('data-watch-version'), '1.3.0');
    await checkNoStageStart();

    await page.reload();
    await beacon.waitFor();
    await page.locator('[data-home-tool="beacon"]').click();
    await beacon.getByRole('button', { name: 'Шаг', exact: true }).click();
    assert.equal(await page.locator('#mt-beacon-palm-walk').getAttribute('data-block'), 'Arc');
    await beacon.getByRole('button', { name: 'Tap BPM', exact: true }).click();
    await beacon.getByRole('button', { name: 'Ещё раз', exact: true }).click();
    const measuredTempo = await beacon.locator('#tap').textContent();
    assert.match(measuredTempo, /\d+ BPM/);
    await beacon.getByRole('button', { name: 'Свернуть Beacon' }).click();
    await beacon.getByRole('button', { name: 'Развернуть Beacon' }).click();

    const palm = page.locator('#mt-beacon-palm-walk');
    await beacon.getByRole('button', { name: 'Скрыть', exact: true }).click();
    await beacon.getByRole('button', { name: 'Пуск', exact: true }).click();
    await palm.waitFor({ state: 'visible' });
    const setHidden = hidden => page.evaluate(hidden => {
      Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
    await setHidden(true);
    await palm.waitFor({ state: 'hidden' });
    await setHidden(false);
    await palm.waitFor({ state: 'visible', timeout: 5000 });
    await page.reload();
    await palm.waitFor({ state: 'visible', timeout: 5000 });
    const newTab = await context.newPage();
    try {
      await newTab.goto(base);
      await newTab.locator('#mt-aside-beacon-live').waitFor();
      await newTab.locator('#mt-beacon-palm-walk').waitFor({ state: 'hidden' });
    } finally {
      await newTab.close();
    }
    if (await page.locator('[data-home-tool="beacon"]').isVisible()) await page.locator('[data-home-tool="beacon"]').click();
    await beacon.getByRole('button', { name: 'Стоп', exact: true }).click();
    await setHidden(true);
    await setHidden(false);
    await palm.waitFor({ state: 'hidden' });

    await control.dispatchEvent('click');
    await beacon.waitFor({ state: 'detached' });
    assert.equal(await page.locator('#mt-beacon-palm-walk').count(), 0);
    assert.equal(await page.evaluate(() => window.mythTraceBeaconWatch), undefined);
    await page.reload();
    assert.equal(await beacon.count(), 0);
    await checkNoStageStart();

    await page.goto(new URL('?beacon=1', base).href);
    await beacon.waitFor();
    assert.equal(await beacon.locator('#tap').textContent(), measuredTempo);
    await control.dispatchEvent('click');
    assert(!new URL(page.url()).searchParams.has('beacon'));
    await page.reload();
    assert.equal(await beacon.count(), 0);
    await checkNoStageStart();
  } finally {
    await browser.close();
  }
});

test('Beacon Live leaves an existing externally owned overlay alone', { skip }, async () => {
  const { chromium } = await import(pathToFileURL(playwrightModule));
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--mute-audio'] });
  const page = await browser.newPage();
  const entry = new URL('?beacon=1', base).href;
  await page.route(entry, async route => {
    const response = await route.fetch();
    const html = await response.text();
    await route.fulfill({
      response,
      body: html.replace('<script src="./stage-entry.js', `<script>
        const external = document.createElement('aside');
        external.id = 'mt-aside-beacon-live';
        external.attachShadow({mode:'open'}).textContent = 'External Beacon';
        document.body.append(external);
        const externalWalk = document.createElement('div');
        externalWalk.id = 'mt-beacon-palm-walk';
        document.body.append(externalWalk);
      </script><script src="./stage-entry.js`),
    });
  });
  try {
    await page.goto(entry);
    const beacon = page.locator('#mt-aside-beacon-live');
    assert.equal(await beacon.count(), 1);
    assert.equal(await beacon.evaluate(node => node.shadowRoot.textContent), 'External Beacon');
    assert.equal(await page.locator('#mt-beacon-palm-walk').count(), 1);
    await page.locator('[data-beacon-companion-toggle]').dispatchEvent('click');
    assert.equal(await beacon.evaluate(node => node.shadowRoot.textContent), 'External Beacon');
    assert.equal(await page.locator('#mt-beacon-palm-walk').count(), 1);
  } finally {
    await browser.close();
  }
});

test('Beacon retains the last sustained lag after the frame rate recovers', { skip }, async () => {
  const { chromium } = await import(pathToFileURL(playwrightModule));
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--mute-audio'] });
  const page = await browser.newPage();
  const entry = new URL('?companion-watch-test=1&beacon=1', base).href;
  await page.addInitScript(() => {
    let next = 0;
    const pending = new Map();
    window.requestAnimationFrame = callback => { pending.set(++next, callback); return next; };
    window.cancelAnimationFrame = id => pending.delete(id);
    window.testFrames = (start, end, frameDuration) => {
      for (let time = start; time <= end; time += frameDuration) {
        const callbacks = [...pending.values()];
        pending.clear();
        callbacks.forEach(callback => callback(time));
      }
      return pending.size;
    };
  });
  await page.route(entry, route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><button data-beacon-companion-toggle>Beacon Live</button><script src="./beacon-companion.js" type="module"></script>',
  }));
  try {
    await page.goto(entry);
    const beacon = page.locator('#mt-aside-beacon-live');
    await beacon.waitFor();
    await page.evaluate(() => window.testFrames(0, 3000, 50));
    assert.equal(await page.evaluate(() => window.mythTraceBeaconWatch.lastEvent.frames), 'lag');
    const lastLag = JSON.parse(await beacon.getAttribute('data-last-lag'));
    assert.equal(lastLag?.fps, 20);
    assert(Number.isFinite(Date.parse(lastLag.at)));
    await page.evaluate(() => window.testFrames(3030, 6200, 30));
    assert.equal(await page.evaluate(() => window.mythTraceBeaconWatch.lastEvent.frames), 'normal');
    assert.deepEqual(JSON.parse(await beacon.getAttribute('data-last-lag')), lastLag);
    await page.locator('[data-beacon-companion-toggle]').dispatchEvent('click');
    assert.equal(await page.evaluate(() => window.testFrames(6230, 6400, 30)), 0, 'disabling Beacon releases its animation frame');
  } finally {
    await browser.close();
  }
});
