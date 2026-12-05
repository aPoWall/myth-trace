import assert from 'node:assert/strict';
import { chromium } from './qa-browser.mjs';

const origin = process.env.MYTHTRACE_TEST_ORIGIN || 'http://127.0.0.1:18976';
const browser = await chromium.launch({ channel:'chrome', args:['--use-angle=metal', '--mute-audio'] });
try {
  const page = await browser.newPage({ viewport:{ width:1200, height:760 } });
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error('No devices in this test'));
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(origin + '/?panel=light');
  const mode = page.locator('[data-score-follow-geometry]');
  const start = page.locator('[data-score-start]');
  const snapshot = () => page.evaluate(() => window.mythTraceStage.observe('Beacon').lightAgent);
  assert.equal(await mode.inputValue(), 'score');
  const palette = page.locator('[data-geometry-palette]');
  const harmony = page.locator('[data-geometry-harmony]');
  const original = [await palette.inputValue(), await harmony.inputValue()];
  await page.locator('[data-score-template]').selectOption('train');
  await page.locator('[data-score-tempo]').fill('90');
  await mode.selectOption('frost');
  assert.equal((await snapshot()).active, false);
  await start.click();

  async function rise() {
    assert.equal(await page.evaluate(() => document.elementFromPoint(300, 540)?.id), 'gl');
    await page.mouse.move(300, 540);
    await page.mouse.down();
    // Give the gesture a stationary origin before crossing the threshold.
    await page.waitForTimeout(800);
    for (let y = 520; y >= 210; y -= 10) {
      await page.mouse.move(300, y);
      await page.waitForTimeout(42);
    }
    await page.mouse.up();
    const { lastReply } = await snapshot();
    assert.equal(lastReply?.direction, 'rising');
    assert.equal(lastReply.note, 'G4');
    return lastReply;
  }
  let reply = await rise();
  assert.equal(reply.palette, 'frost');
  assert.equal(reply.harmonyNote, 'D5');
  await mode.selectOption('trace');
  reply = await rise();
  assert.equal(reply.palette, 'trace');
  assert.equal(reply.harmony, 'solo');
  assert.equal(reply.harmonyNote, undefined);
  assert.deepEqual([await palette.inputValue(), await harmony.inputValue()], original);
  await mode.selectOption('score');
  reply = await rise();
  assert.equal(reply.palette, undefined);
  assert.equal(reply.harmonyNote, undefined);
  await mode.selectOption('live');
  const preset = { format:'mythtrace-geometry', version:1, layers:{ trail:.5 }, shadow:null, palette:'mono', harmony:'octaves' };
  await page.locator('[data-geometry-file]').setInputFiles({
    name:'octaves.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify(preset)),
  });
  await page.waitForFunction(() => document.querySelector('[data-geometry-harmony]').value === 'octaves');
  reply = await rise();
  assert.equal(reply.palette, 'mono');
  assert.equal(reply.harmonyNote, 'G5');
  assert.equal(await page.locator('[data-score-geometry-hint]').textContent(), 'Last gesture · mono · G4 + G5');
  await start.click();
  await page.reload();
  assert.equal(await mode.inputValue(), 'live');
  assert.equal((await snapshot()).active, false);
  await page.setViewportSize({width:390,height:844});
  await mode.scrollIntoViewIfNeeded();
  const bounds = await mode.boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 391);
  assert.deepEqual(errors, []);
  console.log('PASS · G4 + D5 in Frost, G4 solo in Trace and Original, geometry unchanged, preference retained, transport off, 390 px');
} finally { await browser.close(); }
