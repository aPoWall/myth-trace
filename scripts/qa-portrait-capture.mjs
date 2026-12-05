import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from './qa-browser.mjs';

const origin = process.env.MYTHTRACE_TEST_ORIGIN || 'http://localhost:18976';
const folder = await mkdtemp(join(tmpdir(), 'mythtrace-portrait-'));
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
  // Put a red fiducial at 75% of the stage in the final overlay layer.
  // Read its location from the encoded video, independently of the preview.
  await page.addInitScript(() => {
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
      draw.call(this, source, ...args);
      if (source.id === 'overlay' && this.canvas.width === 720 && this.canvas.height === 1280) {
        const [, , width, height] = args;
        this.fillStyle = '#ff0000';
        this.fillRect(width * .72, height * .47, width * .06, height * .06);
      }
    };
  });
  await page.goto(origin + '/?panel=capture');
  const format = page.locator('[data-capture-format]');
  const guide = page.locator('[data-capture-guide]');
  assert.equal(await format.inputValue(), 'stage');
  await format.selectOption('portrait');
  const centered = await guide.boundingBox();
  assert.ok(Math.abs(centered.x + centered.width / 2 - 600) < 2);
  await page.locator('[data-capture-close]').click();
  assert.ok(await guide.isHidden());
  await page.keyboard.press('g');
  await page.locator('[data-frame-draw]').click();
  await page.mouse.move(800, 250);
  await page.mouse.down();
  await page.mouse.move(1000, 450, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.press('l');
  await page.waitForFunction(() => document.querySelector('[data-capture-framing]').textContent.includes('selected frame'));
  const box = await guide.boundingBox();
  assert.ok(Math.abs(box.x + box.width / 2 - 900) < 3);
  assert.ok(Math.abs(box.width / box.height - 9 / 16) < .002);
  const rec = page.locator('[data-capture-record]');
  await rec.click();
  await page.waitForFunction(() => document.querySelector('[data-capture-record]').dataset.recording === 'true');
  assert.ok(await format.isDisabled());
  await page.waitForTimeout(1000);
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.waitForTimeout(1100);
  await rec.click();
  const link = page.locator('.capture-take a').first();
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  const path = join(folder, download.suggestedFilename());
  await download.saveAs(path);
  const streams = JSON.parse(execFileSync('ffprobe', ['-v','error','-show_streams','-of','json',path])).streams;
  assert.equal(streams.length, 1);
  assert.deepEqual([streams[0].width, streams[0].height], [720,1280]);
  for (const seconds of ['0.4','1.6']) {
    const pixel = execFileSync('ffmpeg', ['-loglevel','error','-ss',seconds,'-i',path,'-frames:v','1',
      '-vf','crop=16:16:352:632,scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-']);
    assert.ok(pixel[0] > 170 && pixel[1] < 65 && pixel[2] < 65, 'framed marker missing at ' + seconds);
  }
  await format.selectOption('stage');
  assert.ok(await guide.isHidden());
  console.log('PASS · full stage default · centered and drawn guides · off-center overlay centered in decoded 720×1280 take before and after resize · silent track only');
} finally {
  await browser.close();
  await rm(folder, { recursive: true, force: true });
}
