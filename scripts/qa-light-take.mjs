import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from './qa-browser.mjs';

const origin = process.env.MYTHTRACE_TEST_ORIGIN || 'http://localhost:18976';
const folder = await mkdtemp(join(tmpdir(), 'mythtrace-light-take-'));
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] });
try {
  const page = await browser.newPage({ viewport: { width: 920, height: 700 } });
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new Error('No physical device in this test'); };
  });
  await page.goto(origin + '/?panel=light');
  await page.locator('[data-score-template]').selectOption('train');
  await page.locator('[data-score-level]').fill('65');
  await page.locator('[data-score-start]').click();
  await page.locator('[data-music-close]').click();
  await page.keyboard.press('l');
  const record = page.locator('[data-capture-record]');
  assert.equal(await record.textContent(), 'Record silent video');
  await page.locator('[data-capture-audio]').check();
  assert.equal(await record.textContent(), 'Record video + sound');
  await record.click();
  await page.waitForFunction(() => document.querySelector('[data-capture-record]').dataset.recording === 'true');
  await page.waitForTimeout(4300);
  await record.click();
  const [file] = await Promise.all([
    page.waitForEvent('download'), page.locator('.capture-take a').first().click(),
  ]);
  const path = join(folder, file.suggestedFilename());
  await file.saveAs(path);
  const streams = JSON.parse(execFileSync('ffprobe', ['-v','error','-show_streams','-of','json',path])).streams;
  assert.ok(streams.some(s => s.codec_type === 'video'));
  assert.ok(streams.some(s => s.codec_type === 'audio'));
  const pcm = execFileSync('ffmpeg', ['-v','error','-xerror','-i',path,'-vn','-ac','1','-ar','16000','-f','s16le','-']);
  let peak = 0;
  for (let i = 0; i < pcm.length; i += 2) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)));
  assert.ok(peak > 100 && peak < 32767, 'Expected a clear, unclipped signal in the downloaded take');
  await page.evaluate(() => {
    AudioContext.prototype.createMediaStreamDestination = () => { throw new Error('Simulated route failure'); };
  });
  await record.click();
  await page.waitForFunction(() => document.querySelector('[data-capture-status]').textContent.includes('Stage mix unavailable'));
  assert.equal(await record.getAttribute('data-recording'), 'false');
  assert.equal(await page.locator('.capture-take').count(), 1);
  console.log('PASS · video + decoded sound, PCM peak ' + peak + '/32768 · unavailable mix prevents a silent substitution');
} finally {
  await browser.close();
  await rm(folder, { recursive: true, force: true });
}
