import assert from 'node:assert/strict';
import { chromium } from './qa-browser.mjs';
const origin = process.env.MYTHTRACE_TEST_ORIGIN || 'http://localhost:18976';
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal', '--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.qaDevices = [];
    navigator.mediaDevices.getUserMedia = async c => { window.qaDevices.push(c); throw new DOMException('No test devices', 'NotFoundError'); };
    window.qaPeak = 0;
    const original = AudioContext.prototype.createDynamicsCompressor;
    AudioContext.prototype.createDynamicsCompressor = function () {
      const node = original.call(this), analyser = this.createAnalyser();
      node.connect(analyser);
      const data = new Float32Array(analyser.fftSize);
      setInterval(() => { analyser.getFloatTimeDomainData(data); for (const x of data) window.qaPeak = Math.max(window.qaPeak, Math.abs(x)); }, 50);
      return node;
    };
  });
  await page.goto(origin + '/?panel=light');
  const template = page.locator('[data-score-template]');
  const tempo = page.locator('[data-score-tempo]');
  const level = page.locator('[data-score-level]');
  const travel = page.locator('[data-score-travel]');
  const start = page.locator('[data-score-start]');
  const status = page.locator('[data-beacon-score-status]');
  await template.waitFor({state:'visible'});
  for (const [name, bpm] of [['portrait','48'], ['veil','54'], ['train','64']]) {
    await template.selectOption(name);
    assert.equal(await tempo.inputValue(), bpm, `${name} default tempo`);
  }
  await template.selectOption('portrait');
  await travel.fill('4');
  await level.fill('100');
  await start.click();
  await assertEventually(async () => assert.equal(await start.getAttribute('aria-pressed'),'true'));
  // Keep the pointer on the playable canvas through a full beat.
  for (const y of [240, 450]) {
    assert.equal(await page.evaluate(y => document.elementFromPoint(300, y)?.id, y), 'gl');
  }
  await page.mouse.move(300, 240);
  await page.mouse.down();
  await page.mouse.move(300, 450, {steps: 25});
  await assertEventually(async () => assert.match(await status.textContent(), /pointer/), 5000);
  await assertEventually(async () => assert.ok(await page.evaluate(() => window.qaPeak > .0001), 'no nonzero audio at output mixer'), 7000);
  await page.mouse.up();
  // Supply lifecycle signals explicitly: headless pages can both report visible.
  async function visibility(hidden) {
    await page.evaluate(value => {
      Object.defineProperty(document, 'hidden', { value, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  }
  await visibility(true);
  assert.equal(await start.getAttribute('aria-pressed'), 'true');
  assert.equal(await status.textContent(), 'Waiting for visible stage');
  await visibility(false);
  await assertEventually(async () => assert.match(await status.textContent(), /Portrait halo/));
  await start.click();
  await visibility(true);
  await visibility(false);
  assert.equal(await start.getAttribute('aria-pressed'), 'false');
  await page.locator('[data-light-agent]').click();
  assert.equal(await start.getAttribute('aria-pressed'), 'true');
  await page.locator('#gl').click({position:{x:150,y:280}});
  await page.keyboard.press('x');
  assert.equal(await start.getAttribute('aria-pressed'), 'false');
  await page.setViewportSize({width:390,height:844});
  for (const el of [template, tempo, level, travel, start, status]) {
    await el.scrollIntoViewIfNeeded();
    const box = await el.boundingBox();
    assert.ok(box && box.x >= -1 && box.x + box.width <= 391, 'mobile control overflows viewport');
  }
  assert.deepEqual(await page.evaluate(() => window.qaDevices), []);
  await page.reload();
  await travel.waitFor({state:'visible'});
  assert.equal(await travel.inputValue(), '4', 'Gesture travel must survive reopening');
  const summary = await page.evaluate(() => window.mythTraceStage.observe('Beacon').lightAgent);
  assert.deepEqual(summary, {active:false, template:'portrait', title:'Portrait halo', bpm:48, geometryMode:'score', followStrings:true, stringReply:'last', travelPercent:4, lastReply:null});
  assert.deepEqual(errors, []);
  console.log('PASS: templates, BPM, pointer reaction, real output signal, start/stop, X, visibility, 390px, no device requests. Export audio not tested.');
} finally { await browser.close(); }
async function assertEventually(check, timeout = 3000) {
  const end = Date.now() + timeout;
  for (;;) { try { return await check(); } catch (e) { if (Date.now() >= end) throw e; await new Promise(r => setTimeout(r, 100)); } }
}
