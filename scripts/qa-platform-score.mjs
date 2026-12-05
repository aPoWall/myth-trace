import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from './qa-browser.mjs';

const origin = (process.env.MYTHTRACE_TEST_ORIGIN || 'http://localhost:18976').replace(/\/$/, '');
const folder = await mkdtemp(join(tmpdir(), 'platform-qa-'));
const browser = await chromium.launch({channel:'chrome', args:['--use-angle=metal', '--autoplay-policy=no-user-gesture-required']});
try {
  const page = await browser.newPage({viewport:{width:1200,height:760}, acceptDownloads:true});
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.qaDevices = [];
    navigator.mediaDevices.getUserMedia = async c => { window.qaDevices.push(c); throw new DOMException('No test devices', 'NotFoundError'); };
  });
  await page.goto(origin + '/?panel=light');
  const template = page.locator('[data-score-template]'), status = page.locator('[data-beacon-score-status]');
  const start = page.locator('[data-score-start]');
  await template.selectOption('platform');
  assert.match(await template.locator('option:checked').textContent(), /Last platform/i);
  assert.equal(await page.locator('[data-score-tempo]').inputValue(), '56');
  const rest = page.locator('[data-score-rest-beats]');
  assert.deepEqual(await rest.locator('option').evaluateAll(options => options.map(o => o.value)), ['1','2']);
  assert.equal(await rest.inputValue(), '1', 'legacy default is one quiet beat');
  await rest.selectOption('2');
  assert.equal((await page.evaluate(() => window.mythTraceStage.observe('Codex').lightAgent)).restBeats, 2);
  await page.locator('[data-score-level]').fill('100');
  await page.evaluate(() => {
    window.qaStatus = [];
    const node = document.querySelector('[data-beacon-score-status]');
    const observe = () => window.qaStatus.push({at:performance.now(), text:node.textContent});
    new MutationObserver(observe).observe(node, {childList:true, characterData:true, subtree:true});
    observe();
  });
  await start.click();
  await page.locator('[data-music-close]').click();
  await page.keyboard.press('l');
  await page.locator('[data-capture-audio]').check();
  const record = page.locator('[data-capture-record]');
  await record.click();
  await page.waitForFunction(() => document.querySelector('[data-capture-record]').dataset.recording === 'true');
  const recordingStart = await page.evaluate(() => performance.now());
  await page.locator('[data-capture-close]').click();
  await page.waitForTimeout(2400);
  const idleEnd = await page.evaluate(() => performance.now());
  assert.equal((await page.evaluate(() => window.qaStatus)).filter(x => /\b(D4|A3)\b/.test(x.text)).length, 0, 'idle must not play');
  async function sweep(ms = 2700) {
    const begin = Date.now(); let i = 0;
    await page.mouse.move(130, 340); await page.mouse.down();
    while (Date.now() - begin < ms) {
      await page.mouse.move(i++ % 2 ? 130 : 480, 340);
      await page.waitForTimeout(140);
    }
    await page.mouse.up();
    return page.evaluate(() => performance.now());
  }
  const sweepEnd = await sweep();
  const during = await page.evaluate(() => window.qaStatus);
  assert.ok(during.some(x => /waiting/i.test(x.text)), 'moving gesture should show waiting');
  assert.ok(!during.some(x => /\b(D4|A3)\b/.test(x.text)), 'must wait while moving');
  await page.waitForFunction(() => window.qaStatus.some(x => /\bA3\b/.test(x.text)), null, {timeout:8000});
  const phrase = (await page.evaluate(() => window.qaStatus)).filter(x => /\b(D4|A3)\b/.test(x.text));
  const d = phrase.find(x => /\bD4\b/.test(x.text));
  const a = phrase.find(x => /\bA3\b/.test(x.text));
  assert.ok(d && a && d.at >= sweepEnd && a.at > d.at, 'D4 then A3 after sweep');
  assert.ok(a.at - d.at > 800 && a.at - d.at < 1450, 'notes on consecutive 56 BPM beats');
  await page.waitForTimeout(3000);
  assert.equal((await page.evaluate(() => window.qaStatus)).filter(x => /\b(D4|A3)\b/.test(x.text)).length, phrase.length, 'only one phrase per gesture');
  await page.keyboard.press('l'); await record.click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.locator('.capture-take a').first().click()]);
  const path = join(folder, file.suggestedFilename()); await file.saveAs(path);
  const pcm = execFileSync('ffmpeg', ['-v','error','-i',path,'-vn','-ar','8000','-ac','1','-f','s16le','-'], {maxBuffer:8*1024*1024});
  function peak(frequency, from, until) {
    const n=1600, coeff=2*Math.cos(2*Math.PI*frequency/8000); let best=0;
    for (let s=Math.max(0,Math.floor(from*8000)); s+n<Math.min(pcm.length/2,until*8000); s+=400) {
      let a=0,b=0; for(let j=0;j<n;j++){const v=pcm.readInt16LE(2*(s+j))+coeff*a-b;b=a;a=v;}
      best=Math.max(best,2*Math.sqrt(Math.max(0,a*a+b*b-coeff*a*b))/n);
    } return best;
  }
  const idlePeak = Math.max(peak(293.66,.25,(idleEnd-recordingStart)/1000-.2),peak(220,.25,(idleEnd-recordingStart)/1000-.2));
  const dPeak=peak(293.66,(d.at-recordingStart)/1000-.15,(d.at-recordingStart)/1000+.8);
  const aPeak=peak(220,(a.at-recordingStart)/1000-.15,(a.at-recordingStart)/1000+.8);
  assert.ok(dPeak > 5 && aPeak > 5, `encoded take missing notes: D4 ${dPeak}, A3 ${aPeak}`);
  assert.ok(idlePeak < Math.min(dPeak,aPeak)*.2, `idle audio ${idlePeak} should be silent`);
  await page.locator('[data-capture-close]').click();
  await sweep(1300);
  await page.keyboard.press('x');
  assert.equal(await start.getAttribute('aria-pressed'),'false');
  const stoppedAt = await page.evaluate(() => performance.now());
  await page.waitForTimeout(3000);
  assert.ok(!(await page.evaluate(() => window.qaStatus)).some(x => x.at > stoppedAt && /\b(D4|A3)\b/.test(x.text)), 'X cancels pending phrase');
  await page.locator('[data-light-agent]').click();
  await sweep(1300);
  await page.waitForFunction(t => window.qaStatus.some(x => x.at > t && /\bA3\b/.test(x.text)), stoppedAt, {timeout:8000});
  // String Field manual notes retain their own octave-down response in this mode.
  const duet = await browser.newPage({viewport:{width:1100,height:720}});
  await duet.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { throw new Error('No test devices'); }; });
  await duet.goto(origin + '/?home=1');
  await duet.locator('#enter-kosmodrom').click();
  await duet.waitForFunction(() => document.querySelector('#clip-local').currentTime > .2);
  await duet.locator('[data-action="music"]').click();
  await duet.locator('[data-score-template]').selectOption('platform');
  await duet.locator('[data-score-start]').click();
  await duet.locator('[data-music-close]').click();
  await duet.evaluate(() => {
    window.qaStatus = [];
    const node = document.querySelector('[data-beacon-score-status]');
    new MutationObserver(() => window.qaStatus.push({at:performance.now(), text:node.textContent})).observe(node,{childList:true,characterData:true,subtree:true});
  });
  const bounds = await duet.locator('#stage').boundingBox();
  await duet.mouse.click(bounds.x+bounds.width*.475,bounds.y+bounds.height*.265);
  const hit = await duet.locator('[data-beacon-note]').textContent();
  assert.match(hit,/C3/, 'manual C3 strike must reach String Field');
  const hitAt = await duet.evaluate(() => performance.now());
  await duet.waitForFunction(() => window.mythTraceStage.observe('Codex').lightAgent.lastReply?.input === 'string',null,{timeout:5000});
  const reply = await duet.evaluate(() => window.mythTraceStage.observe('Codex').lightAgent.lastReply);
  assert.equal(reply.note,'C2');
  await duet.waitForTimeout(2600);
  assert.ok(!(await duet.evaluate(() => window.qaStatus)).some(x => x.at > hitAt && /\b(D4|A3)\b/.test(x.text)), 'string response does not trigger a platform gesture phrase');
  // Exercise an independent tracked hand and a manual strike on an isolated score instance.
  const collision = await duet.evaluate(async () => {
    const {bindBeaconScore} = await import('./beacon-score.js');
    const panel = document.querySelector('#music-console').cloneNode(true);
    document.body.append(panel);
    const choose = panel.querySelector('[data-score-template]');
    choose.value = 'platform';
    const rest = panel.querySelector('[data-score-rest-beats]');
    const notes = []; let frameTime = 0;
    const param = () => ({value:0, cancelScheduledValues(){}, setTargetAtTime(){}, setValueAtTime(){}, linearRampToValueAtTime(){}, exponentialRampToValueAtTime(){}});
    const audio = { currentTime:0, createGain(){return {context:audio, gain:param(), connect(){return this;}, disconnect(){}};},
      createOscillator(){const oscillator={frequency:param(), connect(){return this;}, disconnect(){}, start(){notes.push({frequency:oscillator.frequency.value, time:frameTime});}, stop(){}};return oscillator;} };
    const output = {context:audio};
    const fakeStorage = {getItem(){return null;},setItem(){}};
    const score = bindBeaconScore({panel, toggle:document.createElement('button'), session:{async getOutputDestination(){return output;}},
      storage:fakeStorage, announce(){}, stringIsActive: name => name === 'Frame Strings', readGeometry(){return null;}});
    const legacy = {version:1, ...score.preferences()}; delete legacy.restBeats;
    score.restorePreferences(legacy);
    const legacyRest = score.preferences().restBeats;
    rest.value='2'; rest.dispatchEvent(new Event('change'));
    const savedRest = score.preferences().restBeats;
    const snapshotRest = score.snapshot().restBeats;
    panel.querySelector('[data-score-start]').click();
    await Promise.resolve(); await Promise.resolve();
    const ctx = new Proxy({}, {get:(_, key) => key === 'canvas' ? {} : () => {}, set:()=>true});
    const frame = (t,x) => { frameTime=t; return score.update(ctx,t,{hands:[{id:'one',palm:{x,y:.6}}],faces:[],poses:[]},null,1100,720); };
    const move = base => { for(let i=0;i<=6;i++) frame(base+i*200,.1+i*.06); };
    let t = performance.now()-2400;
    move(t);
    for (let i=7;i<=12;i++) frame(t+i*200,.46);
    const waiting = score.snapshot().phrasePhase;
    score.stringPlayed({midi:48,velocity:1},'C3','Frame Strings',{x:.5,y:.5});
    const cancelled = score.snapshot().phrasePhase;
    for (let i=13;i<=30;i++) frame(t+i*200,.46);
    const afterString = score.snapshot().phrasePhase;
    const reply = score.snapshot().lastReply;
    const played = [...notes];
    choose.value='portrait'; choose.dispatchEvent(new Event('change'));
    choose.value='platform'; choose.dispatchEvent(new Event('change'));
    t += 6000; move(t);
    const beforeTemplate = score.snapshot().phrasePhase;
    choose.value='veil'; choose.dispatchEvent(new Event('change'));
    choose.value='platform'; choose.dispatchEvent(new Event('change'));
    const afterTemplate = score.snapshot().phrasePhase;
    t += 2000; move(t);
    const beforeHidden = score.snapshot().phrasePhase;
    Object.defineProperty(document,'hidden',{value:true,configurable:true});
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document,'hidden',{value:false,configurable:true});
    document.dispatchEvent(new Event('visibilitychange'));
    const afterVisible = score.snapshot().phrasePhase;
    const count = notes.length;
    for (let i=7;i<=18;i++) frame(t+i*200,.46);
    const noReplay = notes.length === count;
    // Exact frame clock compares first answer after one versus two quiet beats.
    function measure(restBeats, base) {
      choose.value='portrait'; choose.dispatchEvent(new Event('change'));
      choose.value='platform'; choose.dispatchEvent(new Event('change'));
      rest.value=String(restBeats); rest.dispatchEvent(new Event('change'));
      const startCount=notes.length;
      move(base);
      for(let i=7;i<=30;i++) frame(base+i*200,.46);
      return notes.slice(startCount).map(n => ({...n, time:n.time-base}));
    }
    const one = measure(1,t+10000), two = measure(2,t+20000);
    // Interrupt during the extra quiet beat. The old phrase must not sound at its due time.
    choose.value='portrait'; choose.dispatchEvent(new Event('change'));
    choose.value='platform'; choose.dispatchEvent(new Event('change'));
    rest.value='2'; rest.dispatchEvent(new Event('change'));
    const interruptBase=t+30000; const beforeInterrupt=notes.length;
    move(interruptBase);
    for(let i=7;i<=12;i++) frame(interruptBase+i*200,.46);
    for(let i=13;i<=18;i++) frame(interruptBase+i*200,.46-(i-12)*.06);
    const noOldAfterGesture=notes.length===beforeInterrupt;
    score.stop(); panel.remove();
    return {legacyRest,savedRest,snapshotRest,one,two,noOldAfterGesture,waiting,cancelled,afterString,reply,played,beforeTemplate,afterTemplate,beforeHidden,afterVisible,noReplay};
  });
  assert.equal(collision.legacyRest, 1, 'legacy imported settings default to one quiet beat');
  assert.equal(collision.savedRest, 2, 'preferences retain the selected quiet beats');
  assert.equal(collision.snapshotRest, 2, 'snapshot exposes selected quiet beats');
  assert.equal(collision.one.length, 2);
  assert.equal(collision.two.length, 2);
  assert.ok(collision.two[0].time - collision.one[0].time >= 1000 && collision.two[0].time - collision.one[0].time <= 1300, 'two quiet beats delay reply by one beat');
  assert.ok(collision.noOldAfterGesture, 'new gesture cancels the previous delayed answer');
  assert.equal(collision.waiting, 'waiting');
  assert.ok(!['waiting','resolving'].includes(collision.cancelled));
  assert.ok(!['waiting','resolving'].includes(collision.afterString));
  assert.equal(collision.reply?.note,'C2');
  assert.equal(collision.played.length,1);
  assert.ok(Math.abs(collision.played[0].frequency-65.406)<.01, 'only C2 plays after string strike');
  assert.equal(collision.beforeTemplate,'waiting');
  assert.ok(!['waiting','resolving'].includes(collision.afterTemplate));
  assert.equal(collision.beforeHidden,'waiting');
  assert.ok(!['waiting','resolving'].includes(collision.afterVisible));
  assert.ok(collision.noReplay, 'visibility restoration does not replay a cancelled phrase');
  await duet.close();
  assert.deepEqual(await page.evaluate(() => window.qaDevices), []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({result:'PASS', idlePeak, dPeak, aPeak, beatMs:Math.round(a.at-d.at), sweepToD:Math.round(d.at-sweepEnd), restOneFirst:collision.one[0].time, restTwoFirst:collision.two[0].time, legacyRest:collision.legacyRest, noOldAfterGesture:collision.noOldAfterGesture}));
} finally { await browser.close(); await rm(folder,{recursive:true,force:true}); }
