import assert from 'node:assert/strict';
import { chromium } from './qa-browser.mjs';

const origin = process.env.MYTHTRACE_TEST_ORIGIN || 'http://localhost:8787';
const microphones = [
  { id: 'mythtrace-qa-mic-a', label: 'QA Desk Microphone', frequency: 317 },
  { id: 'mythtrace-qa-mic-b', label: 'QA Stage Microphone', frequency: 719 },
];
const [desk, stage] = microphones;
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--mute-audio', '--use-fake-device-for-media-stream', '--use-angle=metal', '--autoplay-policy=no-user-gesture-required'],
});

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  await page.addInitScript(devices => {
    const qa = { requests: [], tracks: [], missing: null };
    window.looperQA = qa;
    qa.measureTone = (samples, frequency, sampleRate) => {
      let real = 0;
      let imaginary = 0;
      const step = 2 * Math.PI * frequency / sampleRate;
      for (let i = 0; i < samples.length; i++) {
        real += samples[i] * Math.cos(i * step);
        imaginary += samples[i] * Math.sin(i * step);
      }
      return 2 * Math.hypot(real, imaginary) / samples.length;
    };
    const outputs = new Map();
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (target, ...args) {
      const result = connect.call(this, target, ...args);
      if (this.context instanceof AudioContext && target instanceof AudioDestinationNode && !outputs.has(this)) {
        const meter = this.context.createAnalyser();
        connect.call(this, meter, args[0] ?? 0);
        outputs.set(this, meter);
      }
      return result;
    };
    qa.readOutput = frequency => {
      let peak = 0;
      let amplitude = 0;
      let time = 0;
      for (const meter of outputs.values()) {
        const samples = new Float32Array(meter.fftSize);
        meter.getFloatTimeDomainData(samples);
        time = Math.max(time, meter.context.currentTime);
        for (const value of samples) peak = Math.max(peak, Math.abs(value));
        if (frequency) amplitude = Math.max(amplitude, qa.measureTone(samples, frequency, meter.context.sampleRate));
      }
      return { peak, amplitude, time };
    };
    navigator.mediaDevices.enumerateDevices = async () => devices
      .filter(device => device.id !== qa.missing)
      .map(device => ({
        deviceId: device.id,
        groupId: device.id,
        kind: 'audioinput',
        label: device.label,
      }));
    navigator.mediaDevices.getUserMedia = async constraints => {
      const id = constraints?.audio?.deviceId?.exact;
      qa.requests.push({ id: id ?? null, video: Boolean(constraints?.video) });
      const device = devices.find(candidate => candidate.id === id);
      if (!device || qa.missing === id || constraints.video) {
        throw new DOMException('Selected QA microphone unavailable', 'NotFoundError');
      }

      const context = new AudioContext();
      const tone = context.createOscillator();
      const gain = context.createGain();
      const destination = context.createMediaStreamDestination();
      tone.frequency.value = device.frequency;
      gain.gain.value = 0.22;
      tone.connect(gain).connect(destination);
      tone.start();
      await context.resume();

      const [track] = destination.stream.getAudioTracks();
      Object.defineProperty(track, 'label', { value: device.label });
      const stop = track.stop.bind(track);
      track.stop = () => {
        if (track.readyState === 'ended') return;
        stop();
        tone.stop();
        void context.close();
      };
      const settings = track.getSettings.bind(track);
      track.getSettings = () => ({ ...settings(), deviceId: id });
      qa.tracks.push({ track, context });
      return destination.stream;
    };
  }, microphones);

  const panel = page.locator('#voice-looper');
  const open = page.locator('[data-loop-open]:visible').first();
  const device = panel.locator('[data-loop-device]');
  const record = panel.locator('[data-loop-record]');
  const status = panel.locator('[data-loop-status]');
  const effect = panel.locator('[data-loop-effect]');
  const play = panel.locator('[data-loop-play]');
  const undo = panel.locator('[data-loop-undo]');
  const keep = panel.locator('[data-loop-keep]');
  const close = panel.locator('[data-loop-close]');
  const wait = (fn, arg) => page.waitForFunction(fn, arg, { timeout: 15000 });
  const requests = () => page.evaluate(() => window.looperQA.requests);
  const expectedRequests = (...devices) => devices.map(({ id }) => ({ id, video: false }));
  const playing = value => page.locator(`#voice-looper[data-playing="${value}"]`).waitFor({ state: 'attached' });
  const layers = count => page.locator(`#voice-looper[data-layers="${count}"]`).waitFor({ state: 'attached' });
  const phase = value => page.locator(`#voice-looper[data-phase="${value}"]`).waitFor({ state: 'attached' });
  const fillTake = async () => {
    await phase('recording');
    const [index, time] = await page.evaluate(() => {
      const { tracks } = window.looperQA;
      return [tracks.length - 1, tracks.at(-1).context.currentTime];
    });
    await wait(({ index, until }) => window.looperQA.tracks[index].context.currentTime >= until,
      { index, until: time + 0.9 });
  };
  const hear = frequency => wait(hz => window.looperQA.readOutput(hz).amplitude > 0.012, frequency);
  const silent = () => wait(() => window.looperQA.readOutput(0).peak < 0.00001);
  const ended = index => wait(i => window.looperQA.tracks[i]?.track.readyState === 'ended', index);

  const readRecording = () => page.evaluate(() => window.mythTraceStage.readRecording());
  const indicator = page.locator('#mt-aside-beacon-live').locator('#rec');
  const expectIndicator = async text => {
    await page.waitForFunction(text => document.querySelector('#mt-aside-beacon-live')?.shadowRoot?.querySelector('#rec')?.textContent === text, text);
    assert.equal(await indicator.textContent(), text);
  };
  await page.goto(origin.replace(/\/$/, '') + '/?beacon=1', { waitUntil: 'domcontentloaded' });
  const enter = page.locator('#enter-kosmodrom');
  await enter.waitFor();
  assert.deepEqual(await requests(), [], 'boot leaves capture disarmed');
  await enter.click();
  await open.waitFor();
  // Stop the Kosmodrom arrangement so the analyser measures only the looper.
  await page.keyboard.press('x');
  const stageTitle = await page.title();
  await open.click();
  await panel.waitFor();
  assert.equal(await page.title(), stageTitle.replace(' · Myth Trace', ' · Voice Loop · Myth Trace'));
  await layers(0);
  await playing(false);
  for (const microphone of microphones) {
    await device.locator('option', { hasText: microphone.label }).waitFor({ state: 'attached' });
  }
  await device.selectOption({ label: desk.label });
  assert.deepEqual(await requests(), [], 'entering Kosmodrom, opening the looper and selecting an input request no media');

  await phase('idle');
  assert.deepEqual((await readRecording()).sources, []);
  await expectIndicator('○ БЕЗ ЗАПИСИ');
  await record.click();
  await fillTake();
  const voice = await readRecording();
  assert.equal(voice.active, true);
  assert.deepEqual(voice.sources, ['voice-loop']);
  assert.deepEqual(voice.voiceLoop, { phase:'recording', playing:false, layers:0 });
  await expectIndicator('● ЗАПИСЬ · ГОЛОС');
  assert.deepEqual(await requests(), expectedRequests(desk), 'base requests the named device exactly');
  assert.ok((await status.textContent()).includes(desk.label), 'the capture status names the actual microphone');
  assert.ok((await page.evaluate(() => window.looperQA.readOutput(0))).peak < 0.00001,
    'the first dry capture does not monitor the raw input');
  await record.click();
  await layers(1);
  await playing(true);
  await ended(0);
  assert.deepEqual((await readRecording()).sources, []);
  await expectIndicator('▷ ГОЛОС ПО КРУГУ');
  await hear(desk.frequency);
  const thirdCycle = await page.evaluate(() => {
    const qa = window.looperQA;
    return qa.readOutput(0).time + 2.2 * qa.tracks[0].context.currentTime;
  });
  await wait(({ frequency, after }) => {
    const output = window.looperQA.readOutput(frequency);
    return output.time >= after && output.amplitude > 0.012;
  }, { frequency: desk.frequency, after: thirdCycle });

  await play.click();
  await playing(false);
  await silent();
  await play.click();
  await playing(true);
  await hear(desk.frequency);
  await effect.focus();
  await page.keyboard.press('x');
  await playing(false);
  await silent();
  await play.click();
  await playing(true);
  assert.deepEqual(await requests(), expectedRequests(desk), 'playback reuses the recorded buffer');

  await device.selectOption({ label: stage.label });
  await record.click();
  await layers(2);
  await playing(true);
  await ended(1);
  assert.deepEqual(await requests(), expectedRequests(desk, stage), 'overdub acquires only the second named device');
  await hear(stage.frequency);

  for (const preset of ['echo', 'radio', 'dry']) {
    await effect.selectOption(preset);
    assert.equal(await effect.inputValue(), preset);
    await layers(2);
    await playing(true);
    await hear(stage.frequency);
  }

  await keep.click();
  await page.locator('#sampler[data-clip-count="1"]').waitFor({ state: 'attached' });
  await undo.click();
  await layers(1);
  await playing(true);
  await keep.click();
  await page.locator('#sampler[data-clip-count="2"]').waitFor({ state: 'attached' });

  await record.click();
  await phase('recording');
  await page.keyboard.press('x');
  await ended(2);
  await playing(false);
  await layers(1);
  await silent();
  assert.deepEqual((await readRecording()).sources, []);
  await expectIndicator('○ БЕЗ ЗАПИСИ');
  assert.deepEqual(await requests(), expectedRequests(desk, stage, stage), 'panic releases an active take without reopening capture');

  if (await panel.isHidden()) await open.click();
  await device.selectOption({ label: stage.label });
  const oldStatus = await status.textContent();
  await page.evaluate(id => { window.looperQA.missing = id; }, stage.id);
  await record.click();
  await wait(previous => {
    const message = document.querySelector('[data-loop-status]').textContent;
    return message !== previous && /(?:unavailable|not found|missing|disconnected|not connected|недоступ)/i.test(message);
  }, oldStatus);
  assert.deepEqual(await requests(), expectedRequests(desk, stage, stage, stage), 'missing exact device does not fall back to another source');
  assert.equal(await page.evaluate(() => window.looperQA.tracks.length), 3);
  await playing(false);
  await close.click();
  await panel.waitFor({ state: 'hidden' });

  assert.equal(await page.title(), stageTitle, 'closing the panel restores the applied scene title');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('#sampler[data-clip-count="2"]').waitFor({ state: 'attached' });
  const saved = await page.evaluate(async frequencies => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('mythtrace-local-sampler');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const clips = await new Promise((resolve, reject) => {
      const request = database.transaction('clips').objectStore('clips').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();

    return Promise.all(clips.map(async clip => {
      const context = new OfflineAudioContext(1, 1, 48000);
      const audio = await context.decodeAudioData(await clip.blob.arrayBuffer());
      const samples = audio.getChannelData(0);
      const amplitudes = frequencies.map(frequency => {
        let amplitude = 0;
        // The circular overdub can wrap through the start of the buffer and reset tone phase.
        for (let offset = 0; offset + 4096 <= samples.length; offset += 4096) {
          const windowed = samples.subarray(offset, offset + 4096);
          amplitude = Math.max(amplitude, window.looperQA.measureTone(windowed, frequency, audio.sampleRate));
        }
        return amplitude;
      });
      return { label: clip.label, duration: audio.duration, amplitudes };
    }));
  }, microphones.map(device => device.frequency));
  assert.equal(saved.length, 2);
  assert.ok(saved.every(clip => /^voice loop/i.test(clip.label)), 'kept loops are named in the local sampler');
  saved.sort((left, right) => left.amplitudes[1] - right.amplitudes[1]);
  const [base, mix] = saved;
  assert.ok(base.duration > 0.4 && Math.abs(base.duration - mix.duration) < 0.03, 'overdubbing and undo preserve the loop length');
  assert.ok(base.amplitudes[0] > 0.025 && base.amplitudes[1] < 0.015, 'undo restores only the first microphone');
  assert.ok(mix.amplitudes.every(amplitude => amplitude > 0.025), 'the saved overdub contains real PCM from both microphones');
  assert.deepEqual(await requests(), [], 'reloading saved clips requests no media');

  if (await enter.isVisible()) await enter.click();
  await open.waitFor();
  await page.keyboard.press('x');
  await page.keyboard.press('l');
  await page.locator('[data-capture-record]').click();
  await expectIndicator('● ЗАПИСЬ · ВИДЕО');
  await page.locator('[data-capture-close]').click();
  await open.click();
  await device.selectOption({ label: desk.label });
  await record.scrollIntoViewIfNeeded();
  const recordBounds = await record.boundingBox();
  assert.ok(recordBounds, 'record button is visible for press-and-hold');
  await page.mouse.move(recordBounds.x + recordBounds.width / 2, recordBounds.y + recordBounds.height / 2);
  await page.mouse.down();
  await fillTake();
  await expectIndicator('● ЗАПИСЬ · ВИДЕО + ГОЛОС');
  assert.deepEqual((await readRecording()).sources, ['video', 'voice-loop']);
  await page.mouse.up();
  await layers(1);
  await playing(true);
  await ended(0);
  await hear(desk.frequency);
  assert.deepEqual(await requests(), expectedRequests(desk), 'press-and-hold records and latches on release');
  await close.click();
  await panel.waitFor({ state: 'hidden' });
  await playing(true);
  await page.keyboard.press('x');
  await playing(false);
  await silent();

  await expectIndicator('○ БЕЗ ЗАПИСИ');
  assert.deepEqual((await readRecording()).sources, []);
  assert.deepEqual(errors, [], 'no uncaught page errors');
  console.log(JSON.stringify({ result: 'pass', origin, microphones: microphones.map(device => device.label), saved }));
} finally {
  await browser.close();
}
