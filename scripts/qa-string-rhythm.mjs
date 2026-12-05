import assert from 'node:assert/strict';
import { chromium } from './qa-browser.mjs';
const origin = (process.env.MYTHTRACE_TEST_ORIGIN || 'http://127.0.0.1:18976').replace(/\/$/, '');
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-angle=metal', '--mute-audio', '--autoplay-policy=no-user-gesture-required'],
});
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 760 } }),
    errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    window.qaDevices = [];
    navigator.mediaDevices.getUserMedia = async (c) => {
      window.qaDevices.push(c);
      throw new DOMException('No test devices', 'NotFoundError');
    };
  });
  await page.goto(origin + '/?panel=light');
  const select = page.locator('[data-score-string-reply]');
  await select.waitFor();
  assert.deepEqual(await select.locator('option').evaluateAll((a) => a.map((x) => x.value)), [
    'last',
    'pair',
  ]);
  assert.equal(await select.inputValue(), 'last');
  await select.selectOption('pair');
  await page.reload();
  await select.waitFor();
  assert.equal(await select.inputValue(), 'pair', 'mode persists in UI');
  const results = await page.evaluate(async () => {
    const { bindBeaconScore } = await import('./beacon-score.js');
    let t = 10000;
    Object.defineProperty(performance, 'now', { configurable: true, value: () => t });
    const ctx = new Proxy({}, { get: () => () => {}, set: () => true });
    async function harness(mode = 'pair') {
      const panel = document.querySelector('#music-console').cloneNode(true);
      document.body.append(panel);
      panel.querySelector('[data-score-template]').value = 'tide';
      // Browser clock and audio clock advance together, including scheduled starts.
      const notes = [];
      const param = () => ({
        value: 0,
        cancelScheduledValues() {},
        cancelAndHoldAtTime() {},
        setTargetAtTime() {},
        setValueAtTime() {},
        linearRampToValueAtTime() {},
        exponentialRampToValueAtTime() {},
      });
      const audio = {
        get currentTime() {
          return t / 1000;
        },
        createGain() {
          return {
            context: audio,
            gain: param(),
            connect() {
              return this;
            },
            disconnect() {},
          };
        },
        createOscillator() {
          let entry;
          const v = {
            frequency: param(),
            connect() {
              return this;
            },
            disconnect() {
              if (entry) entry.disconnected = true;
            },
            start(when) {
              entry = { frequency: v.frequency.value, time: t, when, stops: [], disconnected: false };
              notes.push(entry);
            },
            stop(when) {
              if (entry) entry.stops.push(when);
            },
          };
          return v;
        },
      };
      const bus = audio.createGain();
      const score = bindBeaconScore({
        panel,
        toggle: document.createElement('button'),
        session: {
          async getOutputDestination() {
            return bus;
          },
        },
        storage: {
          getItem() {
            return null;
          },
          setItem() {},
        },
        announce() {},
        stringIsActive: (n) => n === 'Frame Strings',
        readGeometry() {
          return null;
        },
      });
      const control = panel.querySelector('[data-score-string-reply]');
      control.value = mode;
      control.dispatchEvent(new Event('change'));
      panel.querySelector('[data-score-start]').click();
      await Promise.resolve();
      await Promise.resolve();
      let changes = [],
        last = '';
      function tick(ms = 20) {
        t += ms;
        score.update(ctx, t, { camera: { active: false }, hands: [], poses: [], faces: [] }, null, 1200, 760);
        const r = score.snapshot().lastReply;
        const key = JSON.stringify(r);
        if (r && key !== last) {
          changes.push({ time: t, ...r });
          last = key;
        }
      }
      function advance(ms) {
        for (let i = 0; i < Math.ceil(ms / 20); i++) tick();
      }
      function hit(midi, name) {
        score.stringPlayed({ midi, velocity: 1 }, name, 'Frame Strings', { x: 0.5, y: 0.5 });
      }
      async function close() {
        score.stop();
        panel.remove();
      }
      return { panel, score, control, notes, changes, advance, hit, close };
    }
    function pair(h) {
      h.hit(48, 'C3');
      h.advance(250);
      h.hit(50, 'D3');
    }
    const normal = await harness();
    const pref = normal.score.preferences().stringReply;
    pair(normal);
    normal.advance(4000);
    const phrase = [...normal.changes],
      scheduled = structuredClone(normal.notes);
    await normal.close();
    const legacy = await harness('last');
    pair(legacy);
    legacy.advance(4000);
    const last = [...legacy.changes];
    await legacy.close();
    const single = await harness();
    single.hit(48, 'C3');
    single.advance(250);
    single.hit(48, 'C3');
    single.advance(4000);
    const same = [...single.changes];
    await single.close();
    const stop = await harness();
    pair(stop);
    for (let i = 0; i < 200 && !stop.changes.length; i++) stop.advance(20);
    stop.score.stop();
    stop.advance(1800);
    const stopped = [...stop.changes],
      stopNotes = structuredClone(stop.notes);
    await stop.close();
    const replaced = await harness();
    pair(replaced);
    for (let i = 0; i < 200 && !replaced.changes.length; i++) replaced.advance(20);
    replaced.hit(52, 'E3');
    replaced.advance(3000);
    const interrupted = [...replaced.changes],
      interruptedNotes = structuredClone(replaced.notes);
    await replaced.close();
    const switched = await harness();
    pair(switched);
    for (let i = 0; i < 200 && !switched.changes.length; i++) switched.advance(20);
    switched.control.value = 'last';
    switched.control.dispatchEvent(new Event('change'));
    switched.advance(1800);
    const afterSwitch = [...switched.changes],
      switchNotes = structuredClone(switched.notes);
    const prior = { version: 1, ...switched.score.preferences() };
    delete prior.stringReply;
    prior.followStrings = false;
    switched.score.restorePreferences(prior);
    const old = switched.score.preferences();
    switched.hit(48, 'C3');
    switched.advance(250);
    switched.hit(50, 'D3');
    const count = switched.changes.length;
    switched.advance(3000);
    const disabled = switched.changes.length === count;
    await switched.close();
    return {
      pref,
      phrase,
      scheduled,
      last,
      same,
      stopped,
      stopNotes,
      interrupted,
      interruptedNotes,
      afterSwitch,
      switchNotes,
      old,
      disabled,
    };
  });
  assert.equal(results.pref, 'pair');
  assert.deepEqual(
    results.phrase.map((x) => [x.sourceNote, x.note, x.phraseStep]),
    [
      ['C3', 'C2', 1],
      ['D3', 'D2', 2],
    ],
  );
  assert.ok(
    Math.abs(results.phrase[1].time - results.phrase[0].time - 250) <= 40,
    'pair preserves 250 ms spacing',
  );
  assert.ok(
    results.phrase.every((x) => Math.abs(x.intervalMs - 250) <= 20),
    'snapshot exposes input interval',
  );
  assert.deepEqual(
    results.last.map((x) => [x.sourceNote, x.note]),
    [['D3', 'D2']],
  );
  assert.deepEqual(
    results.same.map((x) => [x.sourceNote, x.note]),
    [['C3', 'C2']],
  );
  assert.ok(
    Math.abs((results.scheduled[1].when - results.scheduled[0].when) * 1000 - 260) < 1,
    'audio notes are scheduled at input interval',
  );
  const cancelled = (items) => {
    const tail = items.find((n) => Math.abs(n.frequency - 73.416) < 0.05);
    return tail?.disconnected && tail.stops.some((s) => s < tail.when);
  };
  assert.ok(
    cancelled(results.stopNotes) && cancelled(results.interruptedNotes) && cancelled(results.switchNotes),
    'pending second oscillator is disconnected and stopped before onset',
  );
  assert.equal(results.stopped.length, 1, 'stop cancels second note');
  assert.ok(
    !results.interrupted.some((x) => x.sourceNote === 'D3'),
    'new pluck cancels previous second note',
  );
  assert.equal(results.afterSwitch.length, 1, 'switching reply mode cancels second note');
  assert.equal(results.old.stringReply, 'last', 'legacy preferences default to last');
  assert.equal(results.old.followStrings, false);
  assert.ok(results.disabled, 'imported followStrings=false prevents replies');
  assert.deepEqual(await page.evaluate(() => window.qaDevices), []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ result: 'PASS', ...results }));
} finally {
  await browser.close();
}
