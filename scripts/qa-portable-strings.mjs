import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from './qa-browser.mjs';
const origin = (process.env.MYTHTRACE_TEST_ORIGIN || 'http://127.0.0.1:18976').replace(/\/$/, '');
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-angle=metal', '--mute-audio', '--autoplay-policy=no-user-gesture-required'],
});
const errors = [];
async function newPage() {
  const context = await browser.newContext({ viewport: { width: 1100, height: 720 }, acceptDownloads: true });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    window.qaDevices = [];
    navigator.mediaDevices.getUserMedia = async (c) => {
      window.qaDevices.push(c);
      throw new DOMException('No test devices', 'NotFoundError');
    };
  });
  await page.goto(origin + '/?panel=frame');
  await page.locator('#frame-console').waitFor();
  return { page, context };
}
const el = (p, key) => p.locator(`[data-${key}]`);
async function music(page) {
  if (await page.locator('#frame-console').isVisible()) await el(page, 'frame-close').click();
  if (await page.locator('#music-console').isHidden()) await page.keyboard.press('i');
  await page.locator('#music-console').waitFor();
  if (!(await page.locator('[data-setup-library]').evaluate((n) => n.open)))
    await page.locator('[data-setup-library] summary').click();
}
async function framePanel(page) {
  if (await page.locator('#music-console').isVisible()) await el(page, 'music-close').click();
  if (await page.locator('#frame-console').isHidden()) await page.keyboard.press('g');
  await page.locator('#frame-console').waitFor();
}
async function createFrame(page) {
  await framePanel(page);
  await el(page, 'frame-draw').click();
  const b = await page.locator('#stage').boundingBox();
  await page.mouse.move(b.x + b.width * 0.2, b.y + b.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.8, b.y + b.height * 0.8, { steps: 10 });
  await page.mouse.up();
  await page.waitForFunction(() => window.mythTraceStage.observe('Codex').frame.phase === 'placed');
  await page.keyboard.press('g');
  if ((await el(page, 'frame-strings').getAttribute('aria-pressed')) !== 'true')
    await el(page, 'frame-strings').click();
  return b;
}
const pos = (b, x, y) => ({ x: b.x + b.width * (0.2 + 0.6 * x), y: b.y + b.height * (0.2 + 0.6 * y) });
async function draw(page, b, x, y) {
  await framePanel(page);
  await el(page, 'frame-strings-draw').click();
  await el(page, 'frame-close').click();
  const a = pos(b, 0.23, 0.25),
    n = pos(b, x, y);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(n.x, n.y, { steps: 14 });
  await page.mouse.up();
  await framePanel(page);
  await el(page, 'frame-strings-draw').click();
}
async function load(page, key, data) {
  await el(page, key).setInputFiles({
    name: 'setup.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(data)),
  });
}
async function download(page) {
  const [f] = await Promise.all([page.waitForEvent('download'), el(page, 'setup-export').click()]);
  return JSON.parse(await readFile(await f.path(), 'utf8'));
}
async function save(page, name) {
  await el(page, 'setup-name').fill(name);
  await el(page, 'setup-save').click();
  return download(page);
}
async function recall(page, name) {
  await el(page, 'setup-list').selectOption({ label: name });
  await el(page, 'setup-recall').click();
}
const layout = (p) =>
  p.evaluate(() => {
    const v = JSON.parse(localStorage.getItem('mythtrace.frame-strings.layout.v1'));
    return { version: v.version, nodes: v.nodes, edges: v.edges };
  });
try {
  const { page, context } = await newPage();
  const box = await createFrame(page);
  await draw(page, box, 0.08, 0.82);
  await music(page);
  await el(page, 'score-template').selectOption('train');
  const first = await save(page, 'QA one');
  assert.equal(first.frameStrings.version, 2);
  assert.ok(Array.isArray(first.frameStrings.nodes) && Array.isArray(first.frameStrings.edges));
  assert.equal('undo' in first.frameStrings, false);
  assert.equal('redo' in first.frameStrings, false);
  await framePanel(page);
  await el(page, 'frame-strings-undo').click();
  await draw(page, box, 0.1, 0.62);
  await music(page);
  await el(page, 'score-template').selectOption('veil');
  const second = await save(page, 'QA two');
  assert.notDeepEqual(first.frameStrings, second.frameStrings);
  await page.reload();
  await music(page);
  await recall(page, 'QA one');
  assert.deepEqual(await layout(page), first.frameStrings);
  assert.equal(await el(page, 'score-template').inputValue(), 'train');
  await recall(page, 'QA two');
  assert.deepEqual(await layout(page), second.frameStrings);
  assert.equal(await el(page, 'score-template').inputValue(), 'veil');
  const fresh = await newPage();
  await music(fresh.page);
  await load(fresh.page, 'setup-file', second);
  await fresh.page.waitForFunction(() => document.querySelector('[data-score-template]').value === 'veil');
  assert.deepEqual(await layout(fresh.page), second.frameStrings);
  await load(fresh.page, 'setup-file', first);
  await fresh.page.waitForFunction(() => document.querySelector('[data-score-template]').value === 'train');
  assert.deepEqual(await layout(fresh.page), first.frameStrings);
  const freshBox = await createFrame(fresh.page);
  await el(fresh.page, 'frame-close').click();
  const hit = pos(freshBox, 0.155, 0.535);
  await fresh.page.mouse.click(hit.x, hit.y);
  await fresh.page.waitForFunction(
    () => /F3\s*·\s*A[–:-]N1/i.test(document.querySelector('[data-frame-strings-status]').textContent),
    null,
    { timeout: 3000 },
  );
  const note = await el(fresh.page, 'frame-strings-status').textContent();
  // Undo the imported layout change, not just the preceding physical edit.
  await framePanel(fresh.page);
  assert.ok(await el(fresh.page, 'frame-strings-undo').isEnabled());
  await el(fresh.page, 'frame-strings-undo').click();
  assert.deepEqual(await layout(fresh.page), second.frameStrings, 'undo restores layout before import');
  await music(fresh.page);
  const old = { ...first };
  delete old.frameStrings;
  old.palette = 'ember';
  await load(fresh.page, 'setup-file', old);
  await fresh.page.waitForFunction(() => document.querySelector('[data-geometry-palette]').value === 'ember');
  assert.deepEqual(await layout(fresh.page), second.frameStrings, 'legacy file keeps current wires');
  const before = await download(fresh.page);
  const malformed = structuredClone(first);
  malformed.palette = 'mono';
  malformed.beaconScore.bpm = 73;
  malformed.frameStrings.edges.push(['a', 'missing']);
  await load(fresh.page, 'setup-file', malformed);
  await fresh.page.waitForFunction(() =>
    /could not|invalid|failed/i.test(document.querySelector('[data-setup-status]').textContent),
  );
  assert.deepEqual(await download(fresh.page), before, 'invalid wire must not apply valid geometry or score');
  const badScore = structuredClone(first);
  badScore.palette = 'frost';
  badScore.beaconScore.bpm = 0;
  await load(fresh.page, 'geometry-file', badScore);
  await fresh.page.waitForFunction(() =>
    /could not/i.test(document.querySelector('[data-sotnik-status]').textContent),
  );
  assert.deepEqual(await download(fresh.page), before, 'invalid Beacon must not alter any part');
  const route = await browser.newContext({ viewport: { width: 1100, height: 720 } });
  const routePage = await route.newPage();
  await routePage.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException('No test devices', 'NotFoundError');
    };
  });
  await routePage.goto(origin + '/?panel=setups');
  await routePage.locator('#music-console').waitFor();
  assert.ok(
    await routePage.locator('[data-setup-list] option').filter({ hasText: 'Quiet carriage' }).count(),
    'built-in setup is listed',
  );
  await route.close();
  assert.deepEqual(await page.evaluate(() => window.qaDevices), []);
  assert.deepEqual(await fresh.page.evaluate(() => window.qaDevices), []);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      result: 'PASS',
      note,
      named: 2,
      legacy: true,
      invalidAtomic: true,
      undo: true,
      devices: 0,
    }),
  );
  await fresh.context.close();
  await context.close();
} finally {
  await browser.close();
}
