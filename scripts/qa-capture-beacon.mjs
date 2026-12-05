import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from './qa-browser.mjs';
const origin=(process.env.MYTHTRACE_TEST_ORIGIN||'http://127.0.0.1:18976').replace(/\/$/,'');
const folder=await mkdtemp(join(tmpdir(),'capture-beacon-'));
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--use-angle=metal','--mute-audio','--autoplay-policy=no-user-gesture-required']});
try {
  const page=await browser.newPage({viewport:{width:1200,height:760},acceptDownloads:true});const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{window.qaDevices=[];navigator.mediaDevices.getUserMedia=async c=>{window.qaDevices.push(c);throw new DOMException('No test devices','NotFoundError');};});
  await page.goto(origin+'/?panel=light');
  await page.locator('[data-score-template]').selectOption('train');
  await page.locator('[data-score-level]').fill('65');
  const music=page.locator('[data-score-start]'), beacon=page.locator('[data-capture-beacon]'),record=page.locator('[data-capture-record]');
  assert.equal(await music.getAttribute('aria-pressed'),'false');
  await page.locator('[data-music-close]').click();await page.keyboard.press('l');
  await beacon.waitFor({state:'visible'});assert.equal(await beacon.getAttribute('aria-pressed'),'false');
  assert.match(await page.locator('[data-capture-beacon-score]').textContent(),/Night train.*64/i);
  await page.locator('[data-capture-audio]').check();await record.click();
  await page.waitForFunction(()=>document.querySelector('[data-capture-record]').dataset.recording==='true');
  const t0=Date.now();assert.equal(await page.locator('.capture-take').count(),0);
  async function check(active){
    const value=String(active);
    await page.waitForFunction(v=>document.querySelector('[data-capture-beacon]').getAttribute('aria-pressed')===v&&document.querySelector('[data-score-start]').getAttribute('aria-pressed')===v,value);
    assert.equal(await record.getAttribute('data-recording'),'true','transport changes must not restart/stop REC');
    assert.equal(await page.locator('.capture-take').count(),0,'no intermediate take');
  }
  await beacon.click();await check(true);await page.waitForTimeout(1400);
  await beacon.click();await check(false);await page.waitForTimeout(400);
  await beacon.click();await check(true);await page.waitForTimeout(1400);
  // Use Music's real button for the reverse direction while keeping capture in progress.
  await page.locator('[data-capture-close]').click();await page.locator('[data-action="music"]').click();
  await music.click();await check(false);
  await music.click();await check(true);await page.waitForTimeout(1200);
  await page.locator('[data-music-close]').click();await page.keyboard.press('l');
  assert.equal(await record.getAttribute('data-recording'),'true');await record.click();
  await page.waitForFunction(()=>document.querySelector('[data-capture-record]').dataset.recording!=='true');
  const takes=page.locator('.capture-take');await takes.first().waitFor();assert.equal(await takes.count(),1);
  async function download(locator,name){const [f]=await Promise.all([page.waitForEvent('download'),locator.click()]);const path=join(folder,name);await f.saveAs(path);return path;}
  const path=await download(takes.first().locator('a').first(),'sound.webm');
  const probe=p=>JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-show_format','-of','json',p])).streams;
  const streams=probe(path);assert.equal(streams.filter(s=>s.codec_type==='video').length,1);assert.equal(streams.filter(s=>s.codec_type==='audio').length,1);
  const video=streams.find(s=>s.codec_type==='video');
  assert.ok(Number(video.duration)>3.5,`continuous take too short after ${Date.now()-t0} ms`);
  execFileSync('ffmpeg',['-v','error','-xerror','-i',path,'-map','0:v:0','-f','null','-']);
  execFileSync('ffmpeg',['-v','error','-xerror','-i',path,'-map','0:a:0','-f','null','-']);
  // Silent capture must remain silent despite the active Beacon transport.
  await page.locator('[data-capture-audio]').uncheck();await record.click();
  await page.waitForFunction(()=>document.querySelector('[data-capture-record]').dataset.recording==='true');
  await beacon.click();await page.waitForFunction(()=>document.querySelector('[data-capture-beacon]').getAttribute('aria-pressed')==='false');
  assert.equal(await record.getAttribute('data-recording'),'true');await beacon.click();
  await page.waitForFunction(()=>document.querySelector('[data-capture-beacon]').getAttribute('aria-pressed')==='true');
  await page.waitForTimeout(1300);await record.click();
  await page.waitForFunction(()=>document.querySelectorAll('.capture-take').length===2);
  const links=await page.locator('.capture-take a[download]').all();let silentPath;
  for(let i=0;i<links.length;i++){const [f]=await Promise.all([page.waitForEvent('download'),links[i].click()]);const p=join(folder,`candidate-${i}.webm`);await f.saveAs(p);if(!probe(p).some(s=>s.codec_type==='audio')){silentPath=p;break;}}
  assert.ok(silentPath,'silent take has no audio stream');
  execFileSync('ffmpeg',['-v','error','-xerror','-i',silentPath,'-map','0:v:0','-f','null','-']);
  await page.setViewportSize({width:390,height:844});await beacon.scrollIntoViewIfNeeded();
  const box=await beacon.boundingBox();assert.ok(box&&box.x>=-1&&box.x+box.width<=391,'Capture Beacon fits 390px');
  assert.deepEqual(await page.evaluate(()=>window.qaDevices),[]);assert.deepEqual(errors,[]);
  console.log(JSON.stringify({result:'PASS',soundStreams:streams.map(s=>s.codec_type),duration:Number(video.duration),silentStreams:probe(silentPath).map(s=>s.codec_type),devices:0}));
} finally {await browser.close();await rm(folder,{recursive:true,force:true});}
