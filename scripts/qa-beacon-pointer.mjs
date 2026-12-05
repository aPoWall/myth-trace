import assert from 'node:assert/strict';
import { chromium } from './qa-browser.mjs';

const origin = process.env.MYTHTRACE_TEST_ORIGIN || 'http://localhost:18976';
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
  await page.goto(origin + '/?panel=light');
  await page.locator('[data-score-template]').selectOption('train');
  await page.locator('[data-score-start]').click();
  await page.locator('[data-music-close]').click();
  await page.keyboard.press('l');
  const status = page.locator('[data-beacon-score-status]');
  const row = await page.locator('[data-capture-format]').boundingBox();
  const overControl = async i => page.mouse.move(row.x + row.width * (i % 2 ? .1 : .9), row.y + row.height / 2);
  for (let i = 0; i < 13; i++) {
    await overControl(i);
    await page.waitForTimeout(170);
    assert.doesNotMatch(await status.textContent(), /· pointer /, 'Moving over Capture must not play the score');
  }
  await page.mouse.move(110, 340);
  await page.mouse.down();
  let played = false;
  for (let i = 0; i < 16; i++) {
    await page.mouse.move(i % 2 ? 110 : 450, 340);
    await page.waitForTimeout(150);
    if ((await status.textContent()).includes('pointer sweeping')) { played = true; break; }
  }
  await page.mouse.up();
  assert.ok(played, 'A real stage sweep must play');
  await overControl(0);
  await page.waitForFunction(() => !document.querySelector('[data-beacon-score-status]').textContent.includes('· pointer '));
  console.log('PASS · Capture controls silent · stage sweep plays · returning to panel releases pointer');
} finally { await browser.close(); }
