import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from './qa-browser.mjs';

const origin = process.env.MYTHTRACE_TEST_ORIGIN || 'http://localhost:18976';
const frame = process.argv.includes('--frame');
const instrument = frame ? 'Frame Strings' : 'String Field';
const folder = await mkdtemp(join(tmpdir(), 'mythtrace-duet-'));
const browser = await chromium.launch({channel: 'chrome', args: ['--use-angle=metal']});
try {
  const page = await browser.newPage({viewport: {width: 1100, height: 720}});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(origin + '/?home=1');
  if (frame) {
    await page.locator('[data-home-tool="light"]').click();
    await page.locator('[data-music-close]').click();
    await page.keyboard.press('g');
    await page.locator('[data-frame-draw]').click();
    const box = await page.locator('#stage').boundingBox();
    await page.mouse.move(box.width * .2, box.height * .2);
    await page.mouse.down();
    await page.mouse.move(box.width * .8, box.height * .8, {steps: 10});
    await page.mouse.up();
    await page.keyboard.press('g');
    await page.locator('[data-frame-strings]').click();
    await page.locator('[data-frame-close]').click();
  } else {
    await page.locator('#enter-kosmodrom').click();
    await page.waitForFunction(() => document.querySelector('#clip-local').currentTime > .2);
  }
  const agent = page.locator('[data-light-agent]');
  await agent.click();
  await page.waitForFunction(() => document.querySelector('[data-beacon-score-status]').textContent.includes('BPM'));
  await page.keyboard.press('l');
  await page.locator('[data-capture-audio]').check();
  const record = page.locator('[data-capture-record]');
  await record.click();
  const start = Date.now();
  await page.locator('[data-capture-close]').click();
  const stage = await page.locator('#stage').boundingBox();
  const strike = async () => {
    await page.mouse.click(stage.x + stage.width * (frame ? .485 : .475), stage.y + stage.height * (frame ? .359 : .265));
  };
  await strike();
  // Each attack replaces the pending response. There must be a rest before the answer.
  for (let i = 0; i < 7; i++) {
    await page.waitForTimeout(170);
    await strike();
    const state = await page.evaluate(() => window.mythTraceStage.observe('Codex').lightAgent);
    assert.notEqual(state.lastReply?.input, 'string', 'The agent played across the phrase');
  }
  const phraseEnd = (Date.now() - start) / 1000;
  await page.waitForFunction(name => document.querySelector('[data-beacon-score-status]').textContent.includes(name + ' · C3 → C2'), instrument);
  const firstAnswerAt = (Date.now() - start) / 1000;
  const {lastReply:reply} = await page.evaluate(() => window.mythTraceStage.observe('Codex').lightAgent);
  assert.deepEqual(reply, {direction:'echo', input:'string', instrument, sourceNote:'C3', midi:36, note:'C2'});
  await page.waitForTimeout(1300);
  // Finish a different phrase on B–C. Only that last pitch should come back.
  await strike();
  await page.waitForTimeout(160);
  const x = frame ? .557 : .595, y = frame ? .416 : .36;
  await page.mouse.click(stage.x + stage.width * x, stage.y + stage.height * y);
  const label = await page.locator(frame ? '[data-frame-strings-status]' : '[data-beacon-note]').textContent();
  const sourceNote = label.split(' · ')[0];
  assert.notEqual(sourceNote, 'C3', 'The second phrase must end on a different pitch');
  await page.waitForFunction(note => window.mythTraceStage.observe('Codex').lightAgent.lastReply?.sourceNote === note, sourceNote);
  const ending = await page.evaluate(() => window.mythTraceStage.observe('Codex').lightAgent.lastReply);
  assert.equal(ending.note, sourceNote.replace(/-?\d+$/, octave => String(Number(octave) - 1)));
  await page.waitForTimeout(1400);
  await agent.click();
  await page.keyboard.press('l');
  await record.click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('.capture-take a').first().click()]);
  const path = join(folder, file.suggestedFilename());
  await file.saveAs(path);
  const pcm = execFileSync('ffmpeg', ['-v','error','-i',path,'-vn','-ar','8000','-ac','1','-f','s16le','-']);
  // Compare the fundamental of the played note and the answer across the recorded file.
  function strongestWindow(frequency, from, until) {
    const n = 1600, coeff = 2 * Math.cos(2 * Math.PI * frequency / 8000);
    let peak = 0, at = 0;
    for (let start = Math.ceil(from * 8000); start + n <= Math.min(until * 8000, pcm.length / 2); start += 400) {
      let a = 0, b = 0;
      for (let j = 0; j < n; j++) {
        const sample = pcm.readInt16LE(2 * (start + j));
        const next = sample + coeff * a - b;
        b = a; a = next;
      }
      const amplitude = 2 * Math.sqrt(Math.max(0, a*a + b*b - coeff*a*b)) / n;
      if (amplitude > peak) { peak = amplitude; at = start / 8000; }
    }
    return {peak, at};
  }
  const pluck = strongestWindow(130.81, 0, phraseEnd + .2), answer = strongestWindow(65.41, phraseEnd + .25, firstAnswerAt + 1.2);
  assert.ok(pluck.peak > 10 && answer.peak > 8, 'Expected both pitches in the downloaded audio');
  if (frame) {
    assert.ok(answer.peak < pluck.peak, 'Frame backing must be quieter than the played note');
    console.log('Frame response level (dB relative to pluck):', (20 * Math.log10(answer.peak / pluck.peak)).toFixed(1));
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({reply, ending, pluck, answer}));
} finally {
  await browser.close();
  await rm(folder, {recursive:true, force:true});
}
