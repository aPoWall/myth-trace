import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const playwrightModule = process.env.PLAYWRIGHT_MODULE;
const source = new URL('../beacon-face-input.js', import.meta.url);

test('face echo follows movement, settles once, and resets across loss and toggle', {
  skip: !playwrightModule && 'set PLAYWRIGHT_MODULE to the installed Playwright entry point',
}, async () => {
  const { chromium } = await import(pathToFileURL(playwrightModule));
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const html = `<!doctype html><meta charset="utf-8"><div id="root">
      <select data-agent-mode><option value="face">face</option><option value="route">route</option></select>
      <div data-face-controls><button data-face-toggle></button><button data-face-echo aria-pressed="false">Echo</button><span data-face-status></span><span data-face-invite hidden>Приглашение</span></div>
      <div data-walk-controls></div></div><script type="module">
      import { bindFaceInput } from '/beacon-face-input.js';
      window.faceInput = bindFaceInput(document.querySelector('#root'), {suspend(){}, resume(){}, destroy(){}}, new AbortController().signal);
      window.faceInput.resume(); window.fixtureReady = true;
      </script>`;
    await page.route('http://fixture.test/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/beacon-face-input.js') return route.fulfill({ contentType: 'text/javascript', body: await readFile(source, 'utf8') });
      if (['/beacon-face-echo.js', '/beacon-auto-focus.js'].includes(path)) return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL('..' + path, import.meta.url), 'utf8') });
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: html });
      return route.abort();
    });
    await page.addInitScript(() => {
      let now = 0, next = 1;
      const callbacks = new Map();
      Object.defineProperty(performance, 'now', { value: () => now });
      window.requestAnimationFrame = callback => { const id = next++; callbacks.set(id, callback); return id; };
      window.cancelAnimationFrame = id => callbacks.delete(id);
      window.fixture = {
        shape: null,
        step(ms) { now += ms; const pending = [...callbacks.values()]; callbacks.clear(); pending.forEach(cb => cb(now)); },
        move(x, y) {
          const point = (dx, dy) => ({ x: x + dx, y: y + dy });
          this.shape = { leftEye: point(-25, -20), rightEye: point(25, -20), nose: point(0, 0), mouth: point(0, 25), width: 100, roll: 0 };
        },
      };
      window.mythTraceStage = { readFaceGeometry: () => window.fixture.shape };
      sessionStorage.clear();
    });
    await page.goto('http://fixture.test/');
    await page.waitForFunction(() => window.fixtureReady);
    const echo = page.locator('[data-face-echo]');
    assert.equal(await echo.getAttribute('aria-pressed'), 'false', 'echo starts off');
    await echo.click();
    assert.equal(await echo.getAttribute('aria-pressed'), 'true');

    const step = async (ms, x, y) => page.evaluate(({ ms, x, y }) => {
      if (x != null) window.fixture.move(x, y);
      window.fixture.step(ms);
    }, { ms, x, y });
    const advance = async ms => { while (ms > 0) { const dt = Math.min(ms, 40); await step(dt); ms -= dt; } };
    const snapshot = () => page.evaluate(() => {
      const face = document.querySelector('#mt-beacon-face');
      const invite = document.querySelector('[data-face-invite]');
      const tip = face.querySelector('[data-echo-tip]');
      const ring = face.querySelector('circle');
      return {
        visible: getComputedStyle(face).display !== 'none',
        invite: !invite.hidden && getComputedStyle(invite).display !== 'none' && getComputedStyle(invite).visibility !== 'hidden',
        state: face.querySelector('[data-echo-drawing]').dataset.state,
        arc: face.querySelector('[data-echo-arc]').getAttribute('d'),
        tip: [Number(tip.getAttribute('cx')), Number(tip.getAttribute('cy'))],
        nose: [Number(ring.getAttribute('cx')), Number(ring.getAttribute('cy'))],
        label: face.querySelector('text').textContent.trim(),
      };
    });
    const distance = s => Math.hypot(s.tip[0] - s.nose[0], s.tip[1] - s.nose[1]);
    await step(40, 200, 200);
    const first = await snapshot();
    assert.equal(first.visible, true);
    assert.equal(first.state, 'idle');
    assert.equal(first.invite, false);
    assert.deepEqual(first.nose, [200, 200]);
    assert.ok(distance(first) < 0.01, 'first detection has zero displacement');
    assert.match(first.label, /^AGENT\.R(?:$|[ ·])/);

    await step(40, 260, 200);
    const right = await snapshot();
    assert.equal(right.state, 'moving');
    assert.deepEqual(right.nose, [260, 200], 'original nose circle stays on nose');
    assert.ok(right.tip[0] - right.nose[0] > 0, 'right motion produces rightward displacement');
    await step(40, 150, 200);
    const left = await snapshot();
    assert.ok(left.tip[0] - left.nose[0] < 0, 'left motion produces leftward displacement');
    assert.notEqual(left.arc, right.arc, 'opposite direction and amplitude change the arc');
    assert.notDeepEqual(left.tip, right.tip, 'opposite motion changes the rebound');
    const movedDistance = distance(left);
    await step(40); // First unchanged sample begins the pause.
    await advance(700);
    const settling = await snapshot();
    assert.ok(distance(settling) < movedDistance, 'echo contracts while held');
    assert.equal(settling.invite, false, 'invitation waits for 1.4 seconds of stillness');
    await advance(800);
    const held = await snapshot();
    assert.equal(held.state, 'still');
    assert.equal(held.invite, true);
    for (let i = 0; i < 5; i++) {
      await advance(400);
      assert.equal((await snapshot()).invite, true, 'invitation remains a single visible prompt during a pause');
    }
    await step(40, 190, 200);
    assert.equal((await snapshot()).invite, false, 'movement clears invitation');
    await step(40);
    await advance(1500);
    assert.equal((await snapshot()).invite, true, 'another pause produces another invitation');
    assert.equal(await page.locator('[data-face-invite]').count(), 1, 'one dedicated invitation element');

    await page.evaluate(() => { window.fixture.shape = null; window.fixture.step(40); });
    const lost = await snapshot();
    assert.equal(lost.visible, false);
    assert.equal(lost.invite, false, 'loss clears invitation');
    await step(40, 400, 300);
    const returned = await snapshot();
    assert.equal(returned.state, 'idle');
    assert.deepEqual(returned.nose, [400, 300]);
    assert.ok(distance(returned) < 0.01, 'reentry has zero displacement');
    await step(40, 450, 300);
    await echo.click();
    assert.equal(await echo.getAttribute('aria-pressed'), 'false');
    assert.equal((await snapshot()).invite, false);
    await echo.click();
    await step(40);
    const reset = await snapshot();
    assert.equal(reset.state, 'idle');
    assert.ok(distance(reset) < 0.01, 'toggle resets displacement');
    await step(40, 470, 300);
    const small = await snapshot();
    await echo.click();
    await echo.click();
    await step(40);
    await step(40, 515, 300);
    const large = await snapshot();
    assert.ok(distance(large) > distance(small), 'larger motion produces a longer rebound after reset');
    await step(300);
    const gap = await snapshot();
    assert.equal(gap.state, 'idle', 'long tracking gap resets the reference');
    assert.ok(distance(gap) < 0.01, 'long tracking gap has no displacement');
    assert.equal(gap.invite, false);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});
