import assert from 'node:assert/strict';
import {chromium} from './qa-browser.mjs';

const origin = (process.env.MYTHTRACE_TEST_ORIGIN || 'http://127.0.0.1:18976').replace(/\/$/, '');
const browser = await chromium.launch({channel:'chrome', headless:true, args:['--use-angle=metal','--mute-audio','--autoplay-policy=no-user-gesture-required']});
const errors=[];
async function newPage(viewport={width:1200,height:760}) {
  const context = await browser.newContext({viewport,acceptDownloads:true});
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {window.qaDevices=[]; navigator.mediaDevices.getUserMedia=async c => {window.qaDevices.push(c);throw new DOMException('No test devices','NotFoundError');};});
  return {page,context};
}
const tool = (page,id) => page.locator(`[data-home-tool="${id}"]`);
const snap = page => page.evaluate(() => window.mythTraceStage.observe('Codex'));
async function checkScore(page,{template,bpm,travel,rest=1,active=false}) {
  await page.locator('#music-console').waitFor({state:'visible'});
  assert.equal(await page.locator('[data-score-template]').inputValue(),template);
  assert.equal(await page.locator('[data-score-tempo]').inputValue(),String(bpm));
  assert.equal(await page.locator('[data-score-level]').inputValue(),'42');
  assert.equal(await page.locator('[data-score-travel]').inputValue(),String(travel));
  assert.equal(await page.locator('[data-score-follow-geometry]').inputValue(),'frost');
  assert.equal(await page.locator('[data-score-follow-strings]').isChecked(),true);
  if(template==='platform') assert.equal(await page.locator('[data-score-rest-beats]').inputValue(),String(rest));
  assert.equal((await snap(page)).lightAgent.active,active);
}
async function exportGeometry(page) {
  const [download] = await Promise.all([page.waitForEvent('download'),page.locator('[data-geometry-export]').evaluate(el=>el.click())]);
  const stream=await download.createReadStream(); let text=''; for await(const part of stream) text+=part.toString();
  const {beaconScore,...geometry}=JSON.parse(text); return geometry;
}
try {
  for(const [id,score] of [['night-train',{template:'train',bpm:64,travel:6}],['last-platform',{template:'platform',bpm:56,travel:4,rest:2}]]) {
    const {page,context}=await newPage();
    await page.goto(origin+'/?home=1');
    await page.waitForSelector('#entry[data-stage-ready="true"]',{state:'attached'});
    await tool(page,id).click();
    await checkScore(page,score);
    assert.deepEqual(await page.evaluate(()=>window.qaDevices),[]);
    await page.locator('[data-home-open]').click();
    await page.locator('[data-home-resume]').click();
    await checkScore(page,score);
    assert.deepEqual(await page.evaluate(()=>window.qaDevices),[]);
    await context.close();
  }
  const {page,context}=await newPage();
  await page.goto(origin+'/?home=1');
  await page.locator('#enter').click();
  // Set a non-default visual scene and a geometry with two free pins using the normal importer.
  await page.locator('[data-action="mode"][data-mode="3"]').click();
  const geometry={format:'mythtrace-geometry',version:1,layers:{lattice:.73,trail:.21},strength:.63,palette:'ember',harmony:'octaves',pins:[{x:.22,y:.33},{x:.71,y:.64}],shadow:null};
  await page.locator('[data-geometry-file]').setInputFiles({name:'qa-geometry.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(geometry))});
  await page.waitForFunction(()=>document.querySelector('[data-geometry-palette]').value==='ember');
  const sceneBefore=(await snap(page)).scene;
  const before=await exportGeometry(page);
  assert.deepEqual(before.pins.map(({x,y})=>({x,y})),geometry.pins);
  for(const [id,score] of [['night-train',{template:'train',bpm:64,travel:6}],['last-platform',{template:'platform',bpm:56,travel:4,rest:2}]]) {
    await page.locator('[data-home-open]').click();
    await tool(page,id).click();
    await checkScore(page,score);
    assert.equal((await snap(page)).scene,sceneBefore,'Home score must preserve current scene');
    assert.deepEqual(await exportGeometry(page),before,'Home score must preserve all geometry and pins');
  }
  // Generic Light retains individual settings; switching a score while active preserves transport.
  await page.locator('[data-score-tempo]').fill('71');
  await page.locator('[data-score-level]').fill('37');
  await page.locator('[data-score-travel]').fill('8');
  await page.locator('[data-score-rest-beats]').selectOption('1');
  await page.locator('[data-score-follow-geometry]').selectOption('trace');
  await page.locator('[data-score-follow-strings]').uncheck();
  await page.locator('[data-home-open]').click();
  await tool(page,'light').click();
  assert.deepEqual(await page.evaluate(()=>['score-template','score-tempo','score-level','score-travel','score-rest-beats','score-follow-geometry'].map(x=>document.querySelector('[data-'+x+']').value)),['platform','71','37','8','1','trace']);
  assert.equal(await page.locator('[data-score-follow-strings]').isChecked(),false);
  await page.locator('[data-score-start]').click();
  assert.equal((await snap(page)).lightAgent.active,true);
  await page.locator('[data-home-open]').click();
  await tool(page,'night-train').click();
  await checkScore(page,{template:'train',bpm:64,travel:6,active:true});
  await page.locator('[data-home-open]').click();
  await tool(page,'last-platform').click();
  await checkScore(page,{template:'platform',bpm:56,travel:4,rest:2,active:true});
  assert.equal((await snap(page)).scene,sceneBefore);
  assert.deepEqual(await exportGeometry(page),before);
  await page.locator('[data-music-close]').click();
  await page.locator('#gl').click({position:{x:150,y:280}});
  await page.keyboard.press('x');
  assert.equal((await snap(page)).lightAgent.active,false);
  await page.locator('[data-home-open]').click();
  await page.locator('[data-home-resume]').click();
  assert.equal((await snap(page)).lightAgent.active,false);
  assert.deepEqual(await page.evaluate(()=>window.qaDevices),[]);
  await context.close();
  // Mobile Home cards remain operable and fully inside the viewport.
  for(const id of ['night-train','last-platform']) {
    const mobile=await newPage({width:390,height:844});
    await mobile.page.goto(origin+'/?home=1');
    await tool(mobile.page,id).scrollIntoViewIfNeeded();
    const box=await tool(mobile.page,id).boundingBox();
    assert.ok(box && box.x>=-1 && box.x+box.width<=391,`${id} overflows mobile`);
    await tool(mobile.page,id).click();
    await checkScore(mobile.page,id==='night-train'?{template:'train',bpm:64,travel:6}:{template:'platform',bpm:56,travel:4,rest:2});
    await mobile.page.locator('#music-console').evaluate(panel => { panel.scrollTop = panel.scrollHeight; });
    await mobile.page.locator('[data-home-open]').click();
    await tool(mobile.page,id).click();
    assert.ok(await mobile.page.locator('[data-score-start]').evaluate(button => {
      const box = button.getBoundingClientRect();
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === button;
    }), 'Start must be reachable after returning from a scrolled Music panel');
    assert.deepEqual(await mobile.page.evaluate(()=>window.qaDevices),[]);
    await mobile.context.close();
  }
  // Hold main.js to verify the lightweight entry handler queues a real early click.
  for (const [id,score] of [['night-train',{template:'train',bpm:64,travel:6}],['last-platform',{template:'platform',bpm:56,travel:4,rest:2}]]) {
    const early=await newPage();
    let release; const gate=new Promise(resolve=>{release=resolve;});
    await early.page.route('**/main.js*',async route=>{await gate; await route.continue();});
    const navigation=early.page.goto(origin+'/?home=1',{waitUntil:'domcontentloaded'});
    await early.page.waitForSelector('script[src*="stage-entry.js"]',{state:'attached'});
    await tool(early.page,id).click();
    assert.equal(await early.page.locator('#entry').getAttribute('data-early-enter'),'tool:'+id);
    assert.notEqual(await early.page.locator('#entry').getAttribute('data-stage-ready'),'true');
    release(); await navigation;
    await early.page.waitForSelector('#entry[data-stage-ready="true"]',{state:'attached'});
    await checkScore(early.page,score);
    assert.deepEqual(await early.page.evaluate(()=>window.qaDevices),[]);
    await early.context.close();
  }
  assert.deepEqual(errors,[]);
  console.log('PASS · cold Home score routes; scene, geometry and pins; custom Light; active switching; X; Home resume; 390px; early clicks; no devices');
} finally { await browser.close(); }
