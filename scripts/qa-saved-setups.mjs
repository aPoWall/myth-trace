import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from './qa-browser.mjs';

const origin = process.env.MYTHTRACE_TEST_ORIGIN || 'http://127.0.0.1:18976';
const browser = await chromium.launch({channel:'chrome', args:['--use-angle=metal','--mute-audio']});
const errors = [];
async function openStudio() {
  const page = await browser.newPage({viewport:{width:1200,height:760}});
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.deviceRequests = 0;
    navigator.mediaDevices.getUserMedia = async () => {
      window.deviceRequests++;
      throw new DOMException('No test devices', 'NotAllowedError');
    };
  });
  await page.goto(origin + '/?panel=light');
  await page.locator('[data-setup-library] summary').click();
  return page;
}
const el = (page, key) => page.locator('[data-' + key + ']');
const base = { format:'mythtrace-geometry', version:1, layers:{mesh:.84}, palette:'frost', harmony:'fifths', shadow:null };
async function loadJSON(page, key, data) {
  await el(page,key).setInputFiles({name:'setup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
}
async function download(page, key) {
  const [file] = await Promise.all([page.waitForEvent('download'), el(page,key).click()]);
  return { filename:file.suggestedFilename(), data:JSON.parse(await readFile(await file.path(),'utf8')) };
}
async function state(page) {
  return page.evaluate(() => {
    const node = attr => document.querySelector('[data-' + attr + ']');
    return [node('score-template').value, node('score-tempo').valueAsNumber, node('score-level').valueAsNumber,
      node('score-travel').valueAsNumber, node('score-follow-strings').checked, node('score-follow-geometry').value,
      node('geometry-palette').value, node('geometry-harmony').value, node('score-start').getAttribute('aria-pressed')];
  });
}
try {
  const page = await openStudio();
  await loadJSON(page, 'geometry-file', base);
  await page.waitForFunction(() => document.querySelector('[data-geometry-palette]').value === 'frost');
  await el(page,'score-template').selectOption('train');
  await el(page,'score-tempo').fill('61');
  await el(page,'score-level').fill('39');
  assert.equal(await el(page,'score-voice-room').isChecked(),true);
  await el(page,'score-voice-room').uncheck();
  await el(page,'score-travel').fill('8');
  await el(page,'score-follow-geometry').selectOption('live');
  await el(page,'setup-name').fill('Ледяной поезд');
  await el(page,'setup-save').click();
  const first = await download(page,'setup-export');
  assert.match(first.filename,/Ледяной поезд/u);
  assert.equal(first.data.beaconScore.bpm,61);
  assert.equal(first.data.beaconScore.voiceRoom,false);
  assert.equal(first.data.palette,'frost');
  assert.equal('active' in first.data.beaconScore,false);

  await loadJSON(page,'setup-file',{...base, palette:'trace', harmony:'solo'});
  await page.waitForFunction(() => document.querySelector('[data-geometry-palette]').value === 'trace');
  const firstState = ['train',61,39,8,true,'live','frost','fifths','false'];
  assert.deepEqual(await state(page),[...firstState.slice(0,6),'trace','solo','false']);
  await el(page,'score-template').selectOption('veil');
  await el(page,'score-follow-strings').uncheck();
  await el(page,'setup-name').fill('Тихий след');
  await el(page,'setup-save').click();
  const second = await download(page,'setup-export');
  const secondState = await state(page);
  await page.reload();
  await page.locator('[data-setup-library] summary').click();
  const list = el(page,'setup-list');
  await list.selectOption({label:'Ледяной поезд'});
  await el(page,'setup-recall').click();
  assert.deepEqual(await state(page),firstState);
  await list.selectOption({label:'Тихий след'});
  await el(page,'setup-recall').click();
  assert.deepEqual(await state(page),secondState);

  const fresh = await openStudio();
  await loadJSON(fresh,'setup-file',first.data);
  await fresh.waitForFunction(() => document.querySelector('[data-score-tempo]').value === '61');
  assert.deepEqual(await state(fresh),firstState);
  assert.equal(await el(fresh,'score-voice-room').isChecked(),false);
  await el(fresh,'score-start').click();
  await fresh.waitForFunction(() => document.querySelector('[data-beacon-score-status]').textContent.includes('Night train'));
  await loadJSON(fresh,'geometry-file',second.data);
  await fresh.waitForFunction(() => document.querySelector('[data-score-template]').value === 'veil');
  assert.deepEqual(await state(fresh),[...secondState.slice(0,-1),'true']);
  await el(fresh,'score-start').click();
  const bad = {...first.data, beaconScore:{...first.data.beaconScore,bpm:0}};
  await loadJSON(fresh,'geometry-file',bad);
  await fresh.waitForFunction(() => document.querySelector('[data-sotnik-status]').textContent.includes('Could not open'));
  assert.deepEqual(await state(fresh),secondState);
  assert.equal(await fresh.evaluate(()=>window.deviceRequests),0);
  assert.equal(await page.evaluate(()=>window.deviceRequests),0);
  await fresh.setViewportSize({width:390,height:844});
  for (const key of ['setup-name','setup-list','setup-save','setup-recall','setup-play','setup-export','setup-import']) {
    const control = el(fresh,key);
    await control.scrollIntoViewIfNeeded();
    const box = await control.boundingBox();
    assert.ok(box && box.x >= -1 && box.x + box.width <= 391, key + ' overflows');
  }
  // Play a named setup via Home, with an existing user frame and a custom wire.
  const playPage = await openStudio();
  await playPage.locator("[data-music-close]").click();
  await playPage.keyboard.press("g");
  await el(playPage, "frame-draw").click();
  const stage = await playPage.locator("#stage").boundingBox();
  await playPage.mouse.move(stage.width * 0.2, stage.height * 0.2);
  await playPage.mouse.down();
  await playPage.mouse.move(stage.width * 0.8, stage.height * 0.8, {
    steps: 10,
  });
  await playPage.mouse.up();
  await playPage.waitForFunction(
    () => window.mythTraceStage.observe("Codex").frame.phase === "placed",
  );
  await playPage.keyboard.press("g");
  await el(playPage, "frame-strings").click();
  await el(playPage, "frame-strings-draw").click();
  await el(playPage, "frame-close").click();
  await playPage.mouse.move(
    stage.width * (0.2 + 0.6 * 0.23),
    stage.height * (0.2 + 0.6 * 0.25),
  );
  await playPage.mouse.down();
  await playPage.mouse.move(
    stage.width * (0.2 + 0.6 * 0.08),
    stage.height * (0.2 + 0.6 * 0.82),
    { steps: 14 },
  );
  await playPage.mouse.up();
  await playPage.keyboard.press("g");
  await el(playPage, "frame-strings-draw").click();
  // Observe the actual frame clipping rectangle rather than relying on a center-only crop.
  await playPage.evaluate(() => {
    const original = CanvasRenderingContext2D.prototype.rect;
    window.qaRects = [];
    window.qaWatchRects = true;
    CanvasRenderingContext2D.prototype.rect = function (x, y, w, h) {
      if (window.qaWatchRects && this.canvas.id === "overlay")
        window.qaRects.push([x, y, w, h]);
      return original.call(this, x, y, w, h);
    };
  });
  const readFrame = async () => {
    await playPage.evaluate(() => {
      window.qaRects = [];
    });
    await playPage.waitForTimeout(200);
    return playPage.evaluate(
      () =>
        window.qaRects.find(
          ([x, y, w, h]) =>
            Math.abs(x - 240) < 5 &&
            Math.abs(y - 152) < 5 &&
            Math.abs(w - 720) < 5 &&
            Math.abs(h - 456) < 5,
        ) || null,
    );
  };
  const beforeFrame = await readFrame();
  assert.ok(beforeFrame, "user-drawn frame is visible");
  await el(playPage, "frame-close").click();
  await playPage.keyboard.press("i");
  if (!(await playPage.locator("[data-setup-library]").evaluate((n) => n.open)))
    await playPage.locator("[data-setup-library] summary").click();
  await el(playPage, "score-template").selectOption("train");
  await el(playPage, "score-tempo").fill("57");
  await el(playPage, "score-string-reply").selectOption("anchor");
  await el(playPage, "setup-name").fill("QA repeat bass");
  await el(playPage, "setup-save").click();
  const playedSetup = await download(playPage, "setup-export");
  assert.equal(playedSetup.data.beaconScore.stringReply, "anchor");
  assert.ok(
    playedSetup.data.frameStrings.edges.some(
      ([a, b]) => [a, b].includes("a") && [a, b].includes("n1"),
    ),
  );
  await el(playPage, "music-close").click();
  await playPage.keyboard.press("g");
  await el(playPage, "frame-strings-undo").click();
  await el(playPage, "frame-close").click();
  await el(playPage, "home-open").click();
  await playPage.locator('[data-home-tool="setups"]').click();
  if (!(await playPage.locator("[data-setup-library]").evaluate((n) => n.open)))
    await playPage.locator("[data-setup-library] summary").click();
  await el(playPage, "setup-list").selectOption({ label: "QA repeat bass" });
  await el(playPage, "setup-recall").click();
  assert.equal(
    (await playPage.evaluate(() => window.mythTraceStage.observe("Codex")))
      .lightAgent.active,
    false,
    "Recall must not start Beacon",
  );
  assert.equal(
    await playPage.locator("#music-console").isVisible(),
    true,
    "Recall keeps the panel open",
  );
  assert.equal(await el(playPage, "score-string-reply").inputValue(), "anchor");
  // Change to another setup, then Play the named one through the real Home route.
  await el(playPage, "score-template").selectOption("veil");
  await el(playPage, "home-open").click();
  await playPage.locator('[data-home-tool="setups"]').click();
  if (!(await playPage.locator("[data-setup-library]").evaluate((n) => n.open)))
    await playPage.locator("[data-setup-library] summary").click();
  await el(playPage, "setup-list").selectOption({ label: "QA repeat bass" });
  await el(playPage, "setup-play").click();
  await playPage.locator("#music-console").waitFor({ state: "hidden" });
  await playPage.waitForFunction(
    () => window.mythTraceStage.observe("Codex").lightAgent.active,
  );
  assert.equal(await el(playPage, "score-template").inputValue(), "train");
  assert.equal(await el(playPage, "score-tempo").inputValue(), "57");
  assert.equal(await el(playPage, "score-string-reply").inputValue(), "anchor");
  const playedLayout = await playPage.evaluate(() => {
    const l = JSON.parse(
      localStorage.getItem("mythtrace.frame-strings.layout.v1"),
    );
    return { version: l.version, nodes: l.nodes, edges: l.edges };
  });
  assert.deepEqual(playedLayout, playedSetup.data.frameStrings);
  assert.deepEqual(
    await readFrame(),
    beforeFrame,
    "Play preserves user frame coordinates",
  );
  await el(playPage, "home-open").click();
  await playPage.locator('[data-home-tool="setups"]').click();
  await playPage.setViewportSize({ width: 390, height: 844 });
  if (!(await playPage.locator("[data-setup-library]").evaluate((n) => n.open)))
    await playPage.locator("[data-setup-library] summary").click();
  await el(playPage, "setup-list").selectOption({ label: "QA repeat bass" });
  const playButton = el(playPage, "setup-play");
  await playButton.scrollIntoViewIfNeeded();
  const playBounds = await playButton.boundingBox();
  assert.ok(
    playBounds && playBounds.x >= -1 && playBounds.x + playBounds.width <= 391,
    "Play fits 390px",
  );
  await playButton.click();
  await playPage.locator("#music-console").waitFor({ state: "hidden" });
  assert.equal(
    (await playPage.evaluate(() => window.mythTraceStage.observe("Codex")))
      .lightAgent.active,
    true,
    "repeated Play leaves Beacon active",
  );
  await playPage.goto(origin.replace(/\/$/, "") + "/?home=1");
  await playPage.reload();
  await playPage.waitForSelector('#entry[data-stage-ready="true"]', {
    state: "attached",
  });
  const recent = playPage.locator('[data-home-tool="saved-score"]');
  await recent.scrollIntoViewIfNeeded();
  assert.match(
    await recent.textContent(),
    /QA repeat bass/,
    "Home names the persisted personal setup",
  );
  const recentBounds = await recent.boundingBox();
  assert.ok(
    recentBounds &&
      recentBounds.x >= -1 &&
      recentBounds.x + recentBounds.width <= 391,
  );
  assert.equal(
    (await playPage.evaluate(() => window.mythTraceStage.observe("Codex")))
      .lightAgent.active,
    false,
    "reload is silent",
  );
  await recent.click();
  await playPage.locator("#entry").waitFor({ state: "hidden" });
  await playPage.waitForFunction(
    () => window.mythTraceStage.observe("Codex").lightAgent.active,
  );
  assert.equal(await el(playPage, "score-template").inputValue(), "train");
  assert.equal(await el(playPage, "score-tempo").inputValue(), "57");
  assert.equal(await el(playPage, "score-string-reply").inputValue(), "anchor");
  const recentLayout = await playPage.evaluate(() => {
    const l = JSON.parse(
      localStorage.getItem("mythtrace.frame-strings.layout.v1"),
    );
    return { version: l.version, nodes: l.nodes, edges: l.edges };
  });
  assert.deepEqual(recentLayout, playedSetup.data.frameStrings);
  assert.equal(await playPage.evaluate(() => window.deviceRequests), 0);
  await playPage.close();
  const template = await browser.newPage();
  await template.goto(origin + '/?panel=setups&template=quiet-return');
  assert.equal(await el(template, 'setup-list').inputValue(), 'builtin:quiet-return');
  assert.match(await el(template, 'setup-status').innerText(), /soft chord/);
  assert.equal(await el(template, 'score-start').getAttribute('aria-pressed'), 'false');
  await el(template, 'setup-play').click();
  assert.equal(await el(template,'score-voice-room').isChecked(),true);
  await template.waitForFunction(() => window.mythTraceStage.observe('Codex').lightAgent.active);
  const scene = await template.evaluate(() => window.mythTraceStage.observe('Codex'));
  assert.equal(scene.lightAgent.template, 'tide');
  assert.equal(scene.lightAgent.stringReply, 'anchor');
  assert.equal(scene.lightAgent.bpm, 52);
  assert.equal(scene.lightAgent.tideRoot, 51);
  assert.equal(scene.frame.strings, true);
  await template.goto(origin + '/?panel=setups&template=request-stop&beacon=1');
  assert.equal(await el(template, 'setup-list').inputValue(), 'builtin:request-stop');
  assert.equal(await el(template, 'score-start').getAttribute('aria-pressed'), 'false');
  await el(template, 'setup-play').click();
  await template.waitForFunction(() => window.mythTraceStage.readScore().trainWaiting);
  const train = await template.evaluate(() => window.mythTraceStage.readScore());
  assert.equal(train.template, 'train');
  assert.equal(train.bpm, 58);
  assert.equal(train.stringReply, 'last');
  assert.equal(await el(template, 'frame-strings').getAttribute('aria-pressed'), 'true');
  await template.waitForFunction(() => document.querySelector('#mt-aside-beacon-live')
    .shadowRoot.querySelector('[data-hud-score-reply]').textContent.includes('Пауза'));
  await template.close();
  assert.deepEqual(errors,[]);
  console.log('PASS · two named local setups after reload, Unicode export, fresh-profile import, old geometry, live recall, invalid score atomic, library Play, direct Home replay, no devices, 390 px');
} finally { await browser.close(); }
