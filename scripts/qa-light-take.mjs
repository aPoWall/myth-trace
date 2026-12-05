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
  const initialSize = await page.locator('#gl').evaluate(c => [c.width, c.height]);
  await page.waitForTimeout(1400);
  await page.setViewportSize({width: 605, height: 825});
  await page.waitForFunction(([w,h]) => {
    const c = document.querySelector('#gl');
    return c.width !== w && c.height !== h;
  }, initialSize);
  const resizedMs = process.argv.includes('--long') ? 45000 : 2000;
  await page.waitForTimeout(resizedMs);
  assert.ok((await page.locator('[data-capture-status]').textContent()).includes(initialSize.join('×')));
  await page.setViewportSize({width: 920, height: 700});
  await page.locator('[data-light-agent]').click();
  await page.waitForTimeout(3400);
  await record.click();
  const [file] = await Promise.all([
    page.waitForEvent('download'), page.locator('.capture-take a').first().click(),
  ]);
  const path = join(folder, file.suggestedFilename());
  await file.saveAs(path);
  const streams = JSON.parse(execFileSync('ffprobe', ['-v','error','-show_streams','-of','json',path])).streams;
  assert.ok(streams.some(s => s.codec_type === 'video'));
  assert.ok(streams.some(s => s.codec_type === 'audio'));
  const audioDuration = Number(streams.find(s => s.codec_type === 'audio').duration);
  const videoDuration = Number(streams.find(s => s.codec_type === 'video').duration);
  assert.ok(Math.abs(audioDuration - videoDuration) < .35, 'The silent end must last as long as the picture');
  const frames = JSON.parse(execFileSync('ffprobe', ['-v','error','-select_streams','v:0','-show_entries','frame=width,height,best_effort_timestamp_time','-of','json',path])).frames;
  assert.ok(frames.length > 10 && Number(frames.at(-1).best_effort_timestamp_time) > 2 + resizedMs / 1000, 'Incomplete recorded video');
  execFileSync('ffmpeg', ['-v','error','-xerror','-i',path,'-map','0:v:0','-f','null','-']);
  assert.ok(frames.every(frame => frame.width === initialSize[0] && frame.height === initialSize[1]), 'Encoded size changed within one take');
  const pcm = execFileSync('ffmpeg', ['-v','error','-xerror','-i',path,'-vn','-ac','1','-ar','16000','-f','s16le','-'], {maxBuffer: 4 * 1024 * 1024});
  let peak = 0;
  for (let i = 0; i < pcm.length; i += 2) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)));
  let tail = 0;
  for (let i = Math.max(0, pcm.length - 32000); i < pcm.length; i += 2) tail = Math.max(tail, Math.abs(pcm.readInt16LE(i)));
  assert.ok(tail < 20, 'The last second should be silent');
  assert.ok(peak > 100 && peak < 32767, 'Expected a clear, unclipped signal in the downloaded take');
  await page.evaluate(() => {
    AudioContext.prototype.createMediaStreamDestination = () => { throw new Error('Simulated route failure'); };
  });
  await record.click();
  await page.waitForFunction(() => document.querySelector('[data-capture-status]').textContent.includes('Stage mix unavailable'));
  assert.equal(await record.getAttribute('data-recording'), 'false');
  assert.equal(await page.locator('.capture-take').count(), 1);
  // A later take adopts the new framing, even after an audio-route failure.
  await page.setViewportSize({width:605, height:825});
  await page.waitForFunction(() => document.querySelector('#gl').width < 700);
  await page.locator('[data-capture-audio]').uncheck();
  await record.click();
  await page.waitForTimeout(1300);
  await record.click();
  const silentLink = page.locator(`.capture-take a:not([download="${file.suggestedFilename()}"])`);
  await silentLink.waitFor();
  const [silent] = await Promise.all([page.waitForEvent('download'), silentLink.click()]);
  const silentPath = join(folder, silent.suggestedFilename());
  await silent.saveAs(silentPath);
  const next = JSON.parse(execFileSync('ffprobe', ['-v','error','-show_streams','-of','json',silentPath])).streams;
  assert.equal(next.length, 1);
  assert.equal(next[0].codec_type, 'video');
  assert.ok(next[0].height > next[0].width && next[0].width % 2 === 0 && next[0].height % 2 === 0);
  console.log('PASS · fresh portrait take ' + next[0].width + '×' + next[0].height);
  console.log('PASS · stable video through resize + decoded sound, PCM peak ' + peak + '/32768 · unavailable mix prevents a silent substitution');
} finally {
  await browser.close();
  await rm(folder, { recursive: true, force: true });
}
