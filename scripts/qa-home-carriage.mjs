import assert from 'node:assert/strict';
import { chromium } from './qa-browser.mjs';
const origin = (process.env.MYTHTRACE_TEST_ORIGIN || 'http://127.0.0.1:18976').replace(/\/$/, '');
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-angle=metal', '--mute-audio'],
});
const errors = [];
async function open(viewport = { width: 1100, height: 720 }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    window.qaDevices = [];
    navigator.mediaDevices.getUserMedia = async (c) => {
      window.qaDevices.push(c);
      throw new DOMException('No test devices', 'NotFoundError');
    };
    const rect = CanvasRenderingContext2D.prototype.rect;
    CanvasRenderingContext2D.prototype.rect = function (x, y, w, h) {
      if (window.qaRectEnabled && this.canvas.id === 'overlay') window.qaRects.push([x, y, w, h]);
      return rect.call(this, x, y, w, h);
    };
  });
  await page.goto(origin + '/?home=1');
  await page.waitForSelector('#entry[data-stage-ready="true"]', { state: 'attached' });
  return { page, context };
}
const snap = (page) => page.evaluate(() => window.mythTraceStage.observe('Codex'));
async function launch(page) {
  await page.locator('[data-home-tool="quiet-carriage"]').click();
  await page.locator('#entry').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => {
    const s = window.mythTraceStage.observe('Codex');
    return s.frame.phase === 'placed' && s.frame.strings && s.lightAgent.active;
  });
}
async function assertSetup(page) {
  const s = await snap(page);
  assert.equal(s.lightAgent.template, 'train');
  assert.equal(s.lightAgent.bpm, 58);
  assert.equal(await page.locator('[data-score-level]').inputValue(), '28');
  assert.equal(await page.locator('[data-score-string-reply]').inputValue(), 'pair');
  assert.equal(s.frame.strings, true);
}
async function captureCenter(page) {
  await page.keyboard.press('l');
  await page.locator('[data-capture-format]').selectOption('portrait');
  await page.waitForFunction(() =>
    document.querySelector('[data-capture-framing]').textContent.includes('selected frame'),
  );
  const b = await page.locator('[data-capture-guide]').boundingBox();
  await page.locator('[data-capture-close]').click();
  return b.x + b.width / 2;
}
async function rectAt(page) {
  await page.evaluate(() => {
    window.qaRects = [];
    window.qaRectEnabled = true;
  });
  await page.waitForTimeout(300);
  return page.evaluate(() => {
    window.qaRectEnabled = false;
    return (
      window.qaRects.find(
        ([x, y, w, h]) =>
          Math.abs(x - 110) < 5 && Math.abs(y - 216) < 5 && Math.abs(w - 484) < 5 && Math.abs(h - 360) < 5,
      ) || null
    );
  });
}
try {
  const cold = await open();
  await cold.page.locator('[data-home-tool="quiet-carriage"]').waitFor();
  assert.deepEqual(await cold.page.evaluate(() => window.qaDevices), []);
  await launch(cold.page);
  await assertSetup(cold.page);
  await cold.page.locator('[data-home-open]').click();
  await launch(cold.page);
  await assertSetup(cold.page);
  const center = await captureCenter(cold.page);
  assert.ok(Math.abs(center - 550) < 3, `new frame should be centered: ${center}`);
  // Stop Beacon separately; the created Frame Strings still respond to touch.
  await cold.page.locator('[data-light-agent]').click();
  assert.equal((await snap(cold.page)).lightAgent.active, false);
  assert.equal((await snap(cold.page)).frame.strings, true);
  await cold.page.keyboard.press('x');
  let state = await snap(cold.page);
  assert.equal(state.lightAgent.active, false);
  assert.equal(state.frame.strings, false);
  assert.equal(state.frame.support, false);
  assert.deepEqual(await cold.page.evaluate(() => window.qaDevices), []);
  await cold.context.close();
  const existing = await open();
  await existing.page.locator('[data-home-tool="frame"]').click();
  await existing.page.locator('[data-frame-draw]').click();
  const stage = await existing.page.locator('#stage').boundingBox();
  // An off-centre, narrower frame distinguishes preservation from rebuilding the default.
  await existing.page.mouse.move(stage.x + stage.width * 0.10, stage.y + stage.height * 0.30);
  await existing.page.mouse.down();
  await existing.page.mouse.move(stage.x + stage.width * 0.54, stage.y + stage.height * 0.8, { steps: 10 });
  await existing.page.mouse.up();
  await existing.page.waitForFunction(() => window.mythTraceStage.observe('Codex').frame.phase === 'placed');
  await existing.page.keyboard.press('g');
  await existing.page.locator('[data-frame-strings]').click();
  await existing.page.locator('[data-frame-close]').click();
  const before = await rectAt(existing.page);
  assert.ok(before, 'capture actual user frame dimensions from Canvas2D');
  await existing.page.locator('[data-home-open]').click();
  await launch(existing.page);
  await assertSetup(existing.page);
  const after = await rectAt(existing.page);
  assert.deepEqual(after, before, 'Home launch must preserve all four frame coordinates');
  await existing.page.locator('[data-light-agent]').click();
  assert.equal((await snap(existing.page)).frame.strings, true);
  await existing.page.mouse.click(stage.x + stage.width * (0.10 + 0.44 * 0.475), stage.y + stage.height * (0.30 + 0.50 * 0.265));
  await existing.page.waitForFunction(
    () => /C3/.test(document.querySelector('[data-frame-strings-status]').textContent),
    null,
    { timeout: 3000 },
  );
  await existing.page.keyboard.press('x');
  state = await snap(existing.page);
  assert.equal(state.lightAgent.active, false);
  assert.equal(state.frame.strings, false);
  assert.deepEqual(await existing.page.evaluate(() => window.qaDevices), []);
  await existing.context.close();
  const mobile = await open({ width: 390, height: 844 });
  const button = mobile.page.locator('[data-home-tool="quiet-carriage"]');
  await button.scrollIntoViewIfNeeded();
  const box = await button.boundingBox();
  assert.ok(box && box.x >= -1 && box.x + box.width <= 391, 'Home shortcut fits 390px');
  await launch(mobile.page);
  await assertSetup(mobile.page);
  assert.deepEqual(await mobile.page.evaluate(() => window.qaDevices), []);
  await mobile.context.close();
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      result: 'PASS',
      center,
      frameBefore: before,
      frameAfter: after,
      mobile: 390,
      devices: 0,
    }),
  );
} finally {
  await browser.close();
}
