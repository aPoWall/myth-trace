import assert from 'node:assert/strict';
import { chromium } from './qa-browser.mjs';
const origin = (process.env.MYTHTRACE_TEST_ORIGIN || 'http://127.0.0.1:18976').replace(/\/$/, '');
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-angle=metal', '--mute-audio', '--autoplay-policy=no-user-gesture-required'],
});
try {
  const page = await browser.newPage({
      viewport: { width: 1200, height: 760 },
    }),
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
    'anchor',
  ]);
  assert.equal(await select.inputValue(), 'last');
  await select.selectOption('anchor');
  await page.reload();
  await select.waitFor();
  assert.equal(await select.inputValue(), 'anchor', 'anchor mode persists in UI');
  const results = await page.evaluate(async () => {
    const { bindBeaconScore } = await import('./beacon-score.js');
    let t = 10000;
    Object.defineProperty(performance, 'now', {
      configurable: true,
      value: () => t,
    });
    async function harness(mode = 'pair') {
      const canvas = document.createElement('canvas');
      canvas.width = 1200;
      canvas.height = 760;
      const ctx = canvas.getContext('2d');
      const draw = { segments: [] };
      let path = [];
      const begin = ctx.beginPath.bind(ctx),
        move = ctx.moveTo.bind(ctx),
        line = ctx.lineTo.bind(ctx),
        stroke = ctx.stroke.bind(ctx);
      ctx.beginPath = () => {
        path = [];
        begin();
      };
      function point(x, y) {
        const m = ctx.getTransform();
        return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
      }
      ctx.moveTo = (x, y) => {
        path.push({ kind: 'move', ...point(x, y) });
        move(x, y);
      };
      ctx.lineTo = (x, y) => {
        path.push({ kind: 'line', ...point(x, y) });
        line(x, y);
      };
      ctx.stroke = () => {
        if (path.some((p) => p.kind === 'line'))
          draw.segments.push({ path: [...path], alpha: ctx.globalAlpha });
        stroke();
      };
      const panel = document.querySelector('#music-console').cloneNode(true);
      document.body.append(panel);
      panel.querySelector('[data-score-template]').value = 'tide';
      // Browser clock and audio clock advance together, including scheduled starts.
      const notes = [];
      const param = () => ({
        value: 0,
        events: [],
        cancelScheduledValues() {},
        cancelAndHoldAtTime() {},
        setTargetAtTime() {},
        setValueAtTime() {},
        linearRampToValueAtTime(value, when) {
          this.events.push({ value, when });
        },
        exponentialRampToValueAtTime() {},
      });
      let frozenAudioTime = null;
      const audio = {
        get currentTime() {
          return frozenAudioTime ?? t / 1000;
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
            connect(target) {
              v.envelope = target;
              return target;
            },
            disconnect() {
              if (entry) entry.disconnected = true;
            },
            start(when) {
              entry = {
                frequency: v.frequency.value,
                time: t,
                when,
                stops: [],
                disconnected: false,
                ramps: structuredClone(v.envelope?.gain?.events || []),
              };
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
        draw.segments = [];
        ctx.clearRect(0, 0, 1200, 760);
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
      function hit(midi, name, point = { x: 0.5, y: 0.5 }) {
        score.stringPlayed({ midi, velocity: 1 }, name, 'Frame Strings', point);
      }
      async function close() {
        score.stop();
        panel.remove();
      }
      return {
        panel,
        score,
        control,
        notes,
        changes,
        draw,
        advance,
        hit,
        close,
        freezeAudio() {
          frozenAudioTime = t / 1000;
        },
        resumeAudio() {
          frozenAudioTime = null;
        },
      };
    }
    function pair(h) {
      h.hit(48, 'C3');
      h.advance(250);
      h.hit(50, 'D3');
    }
    const p1 = { x: 0.25, y: 0.3 },
      p2 = { x: 0.75, y: 0.7 };
    const lineFor = (h) =>
      h.draw.segments.find(
        (s) =>
          s.path.length === 2 &&
          s.path[0].kind === 'move' &&
          s.path[1].kind === 'line' &&
          Math.abs(s.path[0].x - 300) < 1 &&
          Math.abs(s.path[0].y - 228) < 1,
      ) || null;
    async function setupLine() {
      const h = await harness();
      h.hit(48, 'C3', p1);
      h.advance(260);
      h.hit(50, 'D3', p2);
      for (let i = 0; i < 200 && !h.changes.length; i++) h.advance(20);
      return h;
    }
    const trace = await setupLine();
    trace.advance(120);
    const half = lineFor(trace);
    trace.freezeAudio();
    trace.advance(80);
    const frozen = lineFor(trace);
    trace.resumeAudio();
    trace.advance(60);
    const end = lineFor(trace);
    trace.advance(200);
    const fading = lineFor(trace);
    trace.advance(240);
    const expired = lineFor(trace);
    await trace.close();
    const cut = await setupLine();
    cut.advance(100);
    cut.hit(52, 'E3', { x: 0.1, y: 0.1 });
    cut.advance(20);
    const afterHit = lineFor(cut);
    await cut.close();
    const stoppedTrace = await setupLine();
    stoppedTrace.advance(100);
    stoppedTrace.score.stop();
    stoppedTrace.advance(20);
    const afterStop = lineFor(stoppedTrace);
    await stoppedTrace.close();
    const disabledTrace = await setupLine();
    disabledTrace.advance(100);
    const follow = disabledTrace.panel.querySelector('[data-score-follow-strings]');
    follow.checked = false;
    follow.dispatchEvent(new Event('change'));
    disabledTrace.advance(20);
    const afterDisable = lineFor(disabledTrace);
    await disabledTrace.close();
    const hiddenTrace = await setupLine();
    hiddenTrace.advance(100);
    Object.defineProperty(document, 'hidden', {
      value: true,
      configurable: true,
    });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'hidden', {
      value: false,
      configurable: true,
    });
    document.dispatchEvent(new Event('visibilitychange'));
    hiddenTrace.advance(20);
    const afterHidden = lineFor(hiddenTrace);
    await hiddenTrace.close();
    const plain = await harness('last');
    plain.hit(48, 'C3', p1);
    plain.advance(260);
    plain.hit(50, 'D3', p2);
    for (let i = 0; i < 200 && !plain.changes.length; i++) plain.advance(20);
    plain.advance(120);
    const singleLine = lineFor(plain);
    await plain.close();
    const traceResult = {
      half,
      frozen,
      end,
      fading,
      expired,
      afterHit,
      afterStop,
      afterDisable,
      afterHidden,
      singleLine,
    };
    async function motif(h, first = 48, second = 50, gap = 260) {
      const names = { 48: 'C3', 50: 'D3', 52: 'E3' };
      h.hit(first, names[first], p1);
      h.advance(gap);
      h.hit(second, names[second], p2);
      h.advance(2400);
    }
    const memory = await harness('anchor');
    await motif(memory);
    const learned = structuredClone(memory.changes),
      learnedNotes = structuredClone(memory.notes);
    const n0 = memory.changes.length;
    await motif(memory);
    const repeat = structuredClone(memory.changes.slice(n0)),
      repeatNotes = structuredClone(memory.notes.slice(learnedNotes.length));
    await memory.close();
    const reverseTest = await harness('anchor');
    await motif(reverseTest);
    const revStart = reverseTest.changes.length;
    await motif(reverseTest, 50, 48);
    const reverse = structuredClone(reverseTest.changes.slice(revStart));
    const afterRevStart = reverseTest.changes.length;
    await motif(reverseTest);
    const afterReverse = structuredClone(reverseTest.changes.slice(afterRevStart));
    await reverseTest.close();
    const tempoTest = await harness('anchor');
    await motif(tempoTest);
    const badStart = tempoTest.changes.length;
    await motif(tempoTest, 48, 50, 420);
    const differentTempo = structuredClone(tempoTest.changes.slice(badStart));
    const afterTempoStart = tempoTest.changes.length;
    await motif(tempoTest);
    const afterDifferentTempo = structuredClone(tempoTest.changes.slice(afterTempoStart));
    await tempoTest.close();
    const toleranceTest = await harness('anchor');
    await motif(toleranceTest);
    const toleranceStart = toleranceTest.changes.length;
    await motif(toleranceTest, 48, 50, 300);
    const tolerance = structuredClone(toleranceTest.changes.slice(toleranceStart));
    await toleranceTest.close();
    const expires = await harness('anchor');
    await motif(expires);
    expires.advance(30000);
    const expStart = expires.changes.length;
    await motif(expires);
    const expiredMemory = structuredClone(expires.changes.slice(expStart));
    await expires.close();
    const restart = await harness('anchor');
    await motif(restart);
    restart.score.stop();
    restart.panel.querySelector('[data-score-start]').click();
    await Promise.resolve();
    await Promise.resolve();
    const restartAt = restart.changes.length;
    await motif(restart);
    const restarted = structuredClone(restart.changes.slice(restartAt));
    await restart.close();
    const interruptedMemory = await harness('anchor');
    interruptedMemory.hit(48, 'C3');
    interruptedMemory.advance(260);
    interruptedMemory.hit(50, 'D3');
    for (let i = 0; i < 200 && !interruptedMemory.changes.length; i++) interruptedMemory.advance(20);
    interruptedMemory.hit(52, 'E3');
    interruptedMemory.advance(2400);
    const interruptAt = interruptedMemory.changes.length;
    await motif(interruptedMemory);
    const notLearned = structuredClone(interruptedMemory.changes.slice(interruptAt));
    await interruptedMemory.close();
    const anchorResult = {
      learned,
      learnedNotes,
      repeat,
      repeatNotes,
      reverse,
      afterReverse,
      differentTempo,
      afterDifferentTempo,
      tolerance,
      expiredMemory,
      restarted,
      notLearned,
    };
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
      traceResult,
      anchorResult,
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
  const ar = results.anchorResult;
  assert.deepEqual(
    ar.learned.map((x) => [x.sourceNote, x.note, x.phraseStep]),
    [
      ['C3', 'C2', 1],
      ['D3', 'D2', 2],
    ],
    'first motif plays normal two-note echo',
  );
  assert.equal(ar.repeat.length, 1, 'repeated motif produces exactly one response');
  assert.equal(ar.repeat[0].input, 'string');
  assert.equal(ar.repeat[0].response, 'anchor');
  assert.equal(ar.repeat[0].note, 'C2');
  assert.deepEqual(ar.repeat[0].sourceNotes, ['C3', 'D3']);
  assert.equal(ar.repeat[0].intervalMs, 260);
  assert.equal(ar.repeatNotes.length, 1);
  assert.ok(Math.abs(ar.repeatNotes[0].frequency - 65.406) < 0.01);
  assert.ok(
    ar.repeatNotes[0].ramps[0].value < ar.learnedNotes[0].ramps[0].value,
    'anchor is quieter than the pair',
  );
  assert.equal(ar.tolerance.length, 1);
  assert.equal(ar.tolerance[0].response, 'anchor', '20% timing tolerance recognizes matching motif');
  for (const key of [
    'reverse',
    'afterReverse',
    'differentTempo',
    'afterDifferentTempo',
    'expiredMemory',
    'restarted',
    'notLearned',
  ])
    assert.ok(!ar[key].some((x) => x.response === 'anchor'), `${key} must not be recognized`);
  const tr = results.traceResult;
  assert.ok(tr.half && tr.end && tr.fading, 'pair draws a visible line while growing and fading');
  const end = tr.end.path[1],
    half = tr.half.path[1];
  assert.deepEqual(tr.frozen.path, tr.half.path, 'animation is driven by AudioContext time');
  assert.ok(Math.abs(end.x - 900) < 2 && Math.abs(end.y - 532) < 2, 'line reaches second note coordinates');
  assert.ok(half.x > 300 && half.x < 900 && half.y > 228 && half.y < 532, 'line progresses on both axes');
  assert.ok(Math.abs((half.x - 300) / 600 - (half.y - 228) / 304) < 0.01, 'growth follows a straight line');
  assert.ok(tr.fading.alpha < tr.end.alpha, 'line fades after arrival');
  for (const key of ['expired', 'afterHit', 'afterStop', 'afterDisable', 'afterHidden', 'singleLine'])
    assert.equal(tr[key], null, key + ' must have no line');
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
