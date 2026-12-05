import assert from 'node:assert/strict';
import { chromium } from './qa-browser.mjs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

// Run against a static server serving this checkout, or override the origin.
const origin = process.env.MYTHTRACE_TEST_ORIGIN || 'http://localhost:18976';
const dir = await mkdtemp(join(tmpdir(), 'mythtrace-capture-qa-'));
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage();
  await page.goto(origin.replace(/\/?$/, '/') + '?home=1');
  const recordings = await page.evaluate(async () => {
    const { createSamplerSession } = await import(new URL('./sampler-session.js', location.href));
    const session = createSamplerSession();
    const ctx = await session.getAudioContext();
    const output = await session.getOutputDestination();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 440;
    osc.connect(gain).connect(output);
    osc.start();
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const take = async (label, trim, level) => {
      gain.gain.value = level;
      await wait(350);
      const liveBefore = session.sampleStageOutput().rms;
      const stream = await session.getPerformanceCaptureStream(trim);
      const recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 128000 });
      const chunks = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      const stopped = new Promise((resolve, reject) => { recorder.onstop = resolve; recorder.onerror = reject; });
      recorder.start();
      if (label === 'high12') {
        // Step into and out of a hot signal while the recorder is running.
        gain.gain.value = .04;
        await wait(200);
        gain.gain.value = .95;
        await wait(400);
        gain.gain.value = .04;
        await wait(500);
      } else await wait(900);
      const liveDuring = session.sampleStageOutput().rms;
      recorder.stop();
      await stopped;
      session.releasePerformanceCaptureStream();
      const bytes = new Uint8Array(await new Blob(chunks, { type: recorder.mimeType }).arrayBuffer());
      let binary = '';
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return { label, liveBefore, liveDuring, ended: stream.getAudioTracks().every(track => track.readyState === 'ended'), data: btoa(binary) };
    };
    try {
      return [await take('unity', 0, .04), await take('plus6', 6, .04), await take('plus12', 12, .04), await take('high12', 12, .95), await take('unityAfter', 0, .04), await take('silence', 12, 0)];
    } finally { osc.stop(); session.destroy(); }
  });
  const result = {};
  for (const take of recordings) {
    assert(take.ended, `${take.label}: capture track must end on release`);
    const file = join(dir, `${take.label}.webm`);
    await writeFile(file, Buffer.from(take.data, 'base64'));
    const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'f32le', '-ac', '2', '-ar', '48000', 'pipe:1'], { maxBuffer: 8 * 1024 * 1024 });
    const samples = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
    assert(samples.length > 20000, `${take.label}: encoded audio is missing or too short`);
    let sum = 0, peak = 0, count = 0;
    const channelPeaks = [0, 0];
    for (let i = 0; i < samples.length; i++) channelPeaks[i % 2] = Math.max(channelPeaks[i % 2], Math.abs(samples[i]));
    const transientPeak = Math.max(...channelPeaks);
    // Ignore encoder startup and tail to compare steady state.
    for (let i = 9600; i < samples.length - 9600; i += 2) { const x = samples[i]; sum += x * x; peak = Math.max(peak, Math.abs(x)); count++; }
    result[take.label] = { rms: Math.sqrt(sum / count), peak, transientPeak, channelPeaks, liveBefore: take.liveBefore, liveDuring: take.liveDuring };
  }
  console.log(JSON.stringify(result, null, 2));
  const base = result.unity.rms;
  assert(base > .005, 'unity capture contains audible tone');
  for (const [label, expected] of [['plus6', 6], ['plus12', 12]]) {
    const db = 20 * Math.log10(result[label].rms / base);
    assert(Math.abs(db - expected) < 1.5, `${label}: expected ~${expected} dB, got ${db.toFixed(2)} dB`);
    assert(Math.abs(result[label].liveDuring / result.unity.liveDuring - 1) < .1, `${label}: live stage changed`);
  }
  assert(result.high12.transientPeak < 1, `high-level transient exceeds safe peak: ${result.high12.transientPeak}`);
  assert(Math.abs(20 * Math.log10(result.unityAfter.rms / base)) < 1, 'unity capture must recover after release');
  assert(result.silence.rms < .0005, 'zero input must remain silent');
  console.log('capture trim QA passed');
} finally { await browser.close(); await rm(dir, { recursive: true, force: true }); }
