import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from './qa-browser.mjs';
const origin=(process.env.MYTHTRACE_TEST_ORIGIN||'http://127.0.0.1:18976').replace(/\/$/,'');
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--use-angle=metal','--mute-audio','--autoplay-policy=no-user-gesture-required']});
try {
  const page=await browser.newPage({viewport:{width:1200,height:760}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{window.qaDevices=[];navigator.mediaDevices.getUserMedia=async c=>{window.qaDevices.push(c);throw new DOMException('No test devices','NotFoundError');};});
  await page.goto(origin+'/?panel=low-tide');
  const selector=page.locator('[data-score-template]');await selector.waitFor({state:'visible'});assert.equal(await selector.inputValue(),'tide');
  assert.match(await selector.locator('option:checked').textContent(),/Low tide/i);
  assert.equal(await page.locator('[data-score-tempo]').inputValue(),'52');
  const root=page.locator('[data-score-tide-root]');await root.waitFor({state:'visible'});
  assert.deepEqual(await root.locator('option').evaluateAll(a=>a.map(x=>+x.value)),Array.from({length:12},(_,i)=>48+i));
  assert.equal(await root.inputValue(),'50','default tonic D3');
  await selector.selectOption('portrait');assert.equal(await root.isVisible(),false,'root is specific to Low tide');
  await selector.selectOption('tide');assert.equal(await root.isVisible(),true);
  await root.selectOption('51');await page.reload();await root.waitFor({state:'visible'});assert.equal(await root.inputValue(),'51','reload keeps the edited Low tide');
  await page.goto(origin+'/?panel=light');await page.reload();await root.waitFor({state:'visible'});assert.equal(await root.inputValue(),'51','root persists');
  const [exported]=await Promise.all([page.waitForEvent('download'),page.locator('[data-geometry-export]').evaluate(n=>n.click())]);
  const saved=JSON.parse(await readFile(await exported.path(),'utf8'));assert.equal(saved.beaconScore.tideRoot,51);
  const palette=await page.locator('[data-geometry-palette]').inputValue();
  const invalid=structuredClone(saved);invalid.palette='ember';invalid.beaconScore.bpm=69;invalid.beaconScore.tideRoot=60;
  const file=page.locator('[data-geometry-file]');
  await file.setInputFiles({name:'invalid.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(invalid))});
  await page.waitForFunction(()=>/Could not open/i.test(document.querySelector('[data-sotnik-status]').textContent));
  assert.equal(await root.inputValue(),'51');assert.equal(await page.locator('[data-score-tempo]').inputValue(),'52');assert.equal(await page.locator('[data-geometry-palette]').inputValue(),palette,'invalid import is atomic');
  const legacy=structuredClone(saved);delete legacy.beaconScore.tideRoot;
  await file.setInputFiles({name:'legacy.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(legacy))});
  await page.waitForFunction(()=>document.querySelector('[data-score-tide-root]').value==='50');
  await root.selectOption('51');
  const isolated=await page.evaluate(async()=>{
    const {bindBeaconScore}=await import('./beacon-score.js');
    const panel=document.querySelector('#music-console').cloneNode(true);document.body.append(panel);
    panel.querySelector('[data-score-template]').value='tide';
    const audio=new AudioContext();await audio.resume();const out=audio.createGain();out.connect(audio.destination);
    const meter = audio.createAnalyser();out.connect(meter);
    const peak = () => { const data = new Float32Array(meter.fftSize); meter.getFloatTimeDomainData(data); return Math.max(...data.map(Math.abs)); };
    const create=audio.createOscillator.bind(audio),notes=[];let frameTime=0;
    audio.createOscillator=()=>{const osc=create(), item={osc,started:false,ended:false,time:0};const start=osc.start.bind(osc);osc.start=(...args)=>{item.started=true;item.time=frameTime;return start(...args);};osc.addEventListener('ended',()=>item.ended=true);notes.push(item);return osc;};
    const score=bindBeaconScore({panel,toggle:document.createElement('button'),session:{async getOutputDestination(){return out;}},storage:{getItem(){return null;},setItem(){}},announce(){},stringIsActive(){return false;},readGeometry(){return null;}});
    panel.querySelector('[data-score-start]').click();await Promise.resolve();await Promise.resolve();
    const ctx=new Proxy({}, {get:()=>()=>{},set:()=>true});let t=performance.now();
    function frame(y,{id='body:1',confidence=.95,camera=true,present=true,dt=50,otherFirst=false}={}){
      t+=dt;frameTime=t;
      const pose={id,score:confidence,lastSeen:t,center:{x:.5,y},stale:false};
      score.update(ctx,t,{camera:{active:camera},hands:[],faces:[],poses:present?(otherFirst?[{...pose,id:"bystander",center:{x:.8,y:.9}},pose]:[pose]):[]},null,1200,760);
    }
    function still(y,n=50,opts={}){for(let i=0;i<n;i++)frame(y,opts);}
    function motion(a,b,opts={}){for(let i=0;i<=13;i++)frame(a+(b-a)*i/13,opts);}
    const started=()=>notes.filter(n=>n.started);
    still(.4,100);const quiet=started().length;
    // Jumping identities or losing/reacquiring a tracker is not a gesture.
    still(.65,60,{id:'body:2'});const afterId=started().length;
    still(.2,12,{present:false});still(.2,60,{id:'body:2'});const afterLoss=started().length;
    motion(.2,.6,{confidence:.01});still(.6,45,{confidence:.01});const weak=started().length;
    motion(.2,.6,{camera:false});still(.6,45,{camera:false});const cameraOff=started().length;
    // Reacquire at rest, then move 0.15 over 650 ms with the same identity.
    still(.3,40);const prior=started().length;motion(.3,.45);still(.45,55);
    const down=started().slice(prior).map(n=>n.osc.frequency.value), downReply=score.snapshot().lastReply;
    still(.45,60);const afterDownStill=started().length;
    const beforeUp=started().length;motion(.45,.30);still(.30,55);
    const up=started().slice(beforeUp).map(n=>n.osc.frequency.value), upReply=score.snapshot().lastReply;
    still(.30,60);const afterUpStill=started().length;
    frame(.3,{present:false});
    still(.3,10);
    const beforeDuo = started().length;
    for (let i=0;i<16;i++) frame(.3 + .15*i/15,{otherFirst:i%2===1});
    const duoNotes = started().length-beforeDuo;
    await new Promise(resolve=>setTimeout(resolve,190));
    const beforeBreak = peak();
    frame(.5,{present:false});
    await new Promise(resolve=>setTimeout(resolve,210));
    const afterBreak = peak();
    // Set E-flat root and Frost after verifying the legacy D/A behavior above.
    const root=panel.querySelector('[data-score-tide-root]');root.value='51';root.dispatchEvent(new Event('change'));
    const geom=panel.querySelector('[data-score-follow-geometry]');geom.value='frost';geom.dispatchEvent(new Event('change'));
    frame(.3,{present:false});still(.3,40);const ebStart=started().length;motion(.3,.45);still(.45,55);
    const ebDown=started().slice(ebStart).map(n=>n.osc.frequency.value),ebDownReply=score.snapshot().lastReply;
    const bbStart=started().length;motion(.45,.3);still(.3,55);
    const bbUp=started().slice(bbStart).map(n=>n.osc.frequency.value),bbUpReply=score.snapshot().lastReply;
    const prefRoot=score.preferences().tideRoot;
    score.stop();panel.remove();await audio.close();
    return {ebDown,ebDownReply,bbUp,bbUpReply,prefRoot,duoNotes,beforeBreak,afterBreak,quiet,afterId,afterLoss,weak,cameraOff,prior,down,downReply,afterDownStill,beforeUp,up,upReply,afterUpStill};
  });
  function hasPitch(arr,hz){return arr.some(v=>Math.abs(v-hz)<.05);}
  assert.equal(isolated.prefRoot,51);assert.ok(hasPitch(isolated.ebDown,155.5635)&&hasPitch(isolated.ebDown,233.0819),'falling E♭3 plus Frost B♭3');
  assert.ok(hasPitch(isolated.bbUp,233.0819)&&hasPitch(isolated.bbUp,349.2282),'rising B♭3 plus Frost F4');
  assert.equal(isolated.ebDownReply?.note,'E♭3');assert.equal(isolated.ebDownReply?.harmonyNote,'B♭3');
  assert.equal(isolated.bbUpReply?.note,'B♭3');assert.equal(isolated.bbUpReply?.harmonyNote,'F4');
  assert.equal(isolated.duoNotes, 1, 'keep the moving performer when pose order changes');
  assert.ok(isolated.beforeBreak > .002 && isolated.afterBreak < .00005, 'loss fades the active sound at the output');
  assert.equal(isolated.quiet,0,'long stationary body is silent');
  assert.equal(isolated.afterId,0,'identity switch is silent');
  assert.equal(isolated.afterLoss,0,'loss and reacquisition are silent');
  assert.equal(isolated.weak,0,'weak pose is ignored');
  assert.equal(isolated.cameraOff,0,'camera off is silent');
  assert.equal(isolated.prior,0,'reacquisition is silent');
  const has=(arr,hz)=>arr.some(v=>Math.abs(v-hz)<.05);
  assert.equal(isolated.downReply?.input,'body');assert.equal(isolated.upReply?.input,'body');
  assert.ok(has(isolated.down,146.832),`down should produce D3: ${isolated.down}`);
  assert.ok(has(isolated.up,220),`up should produce A3: ${isolated.up}`);
  assert.equal(isolated.afterDownStill,isolated.beforeUp,'no new note while held after downward motion');
  assert.equal(isolated.afterUpStill,isolated.beforeUp+isolated.up.length,'no new note while held after upward motion');
  await page.locator('[data-score-start]').click();
  await page.locator('[data-music-close]').click();
  await page.evaluate(()=>{window.tideStatus=[];const n=document.querySelector('[data-beacon-score-status]');new MutationObserver(()=>window.tideStatus.push(n.textContent)).observe(n,{childList:true,subtree:true,characterData:true});});
  await page.mouse.move(350,220);await page.mouse.down();
  for(let i=0;i<15;i++){await page.mouse.move(350,220+i*12);await page.waitForTimeout(50);}
  await page.mouse.up();
  await page.waitForFunction(()=>window.tideStatus.some(s=>/E♭3/i.test(s)),null,{timeout:5000});
  assert.ok((await page.evaluate(()=>window.tideStatus)).some(s=>/pointer/i.test(s)), 'pointer demo is identified');
  assert.equal((await page.evaluate(()=>window.mythTraceStage.observe('Codex').lightAgent.lastReply))?.input,'pointer');
  await page.waitForTimeout(1000);await page.mouse.move(350,400);await page.mouse.down();
  for(let i=0;i<15;i++){await page.mouse.move(350,400-i*12);await page.waitForTimeout(50);}
  await page.mouse.up();await page.waitForFunction(()=>window.tideStatus.some(s=>/B♭3/i.test(s)),null,{timeout:5000});
  await page.keyboard.press('x');
  assert.equal((await page.evaluate(()=>window.mythTraceStage.observe('Codex').lightAgent)).active,false);
  assert.deepEqual(await page.evaluate(()=>window.qaDevices),[]);assert.deepEqual(errors,[]);
  // Regression: Quiet return keeps movement and pin editing distinct outside Frame Strings.
  const pathPage=await browser.newPage({viewport:{width:1200,height:760}});
  pathPage.on('pageerror',e=>errors.push(e.message));
  await pathPage.addInitScript(()=>{window.qaDevices=[];navigator.mediaDevices.getUserMedia=async c=>{window.qaDevices.push(c);throw new DOMException('No test devices','NotFoundError');};});
  await pathPage.goto(origin+'/?panel=setups&template=quiet-return');
  await pathPage.locator('[data-setup-play]').click();await pathPage.locator('#music-console').waitFor({state:'hidden'});
  await pathPage.waitForFunction(()=>window.mythTraceStage.observe('Codex').lightAgent.active&&window.mythTraceStage.observe('Codex').frame.strings);
  const pins=()=>pathPage.evaluate(()=>JSON.parse(localStorage.getItem('mythtrace.light-score.v1')).pins);
  const before=await pins();
  await pathPage.evaluate(()=>{window.qaReplies=[];const n=document.querySelector('[data-beacon-score-status]');new MutationObserver(()=>window.qaReplies.push(n.textContent)).observe(n,{childList:true,subtree:true,characterData:true});});
  async function drag(from,to,shift=false){
    if(shift)await pathPage.keyboard.down('Shift');
    await pathPage.mouse.move(from.x,from.y);await pathPage.mouse.down();
    for(let i=1;i<=16;i++){await pathPage.mouse.move(from.x+(to.x-from.x)*i/16,from.y+(to.y-from.y)*i/16);await pathPage.waitForTimeout(45);}
    await pathPage.mouse.up();if(shift)await pathPage.keyboard.up('Shift');
  }
  await drag({x:100,y:240},{x:100,y:430});
  await pathPage.waitForFunction(()=>window.qaReplies.some(s=>/E♭3/.test(s)),null,{timeout:5000});
  assert.equal((await pathPage.evaluate(()=>window.mythTraceStage.observe('Codex').lightAgent.lastReply)).input,'pointer');
  await pathPage.waitForTimeout(800);
  await drag({x:100,y:430},{x:100,y:240});
  await pathPage.waitForFunction(()=>window.qaReplies.some(s=>/B♭3/.test(s)),null,{timeout:5000});
  await pathPage.waitForTimeout(350);assert.deepEqual(await pins(),before,'musical drag must not create a pin');
  await pathPage.mouse.click(100,300);await pathPage.waitForTimeout(350);
  const clicked=await pins();assert.equal(clicked.length,before.length+1,'normal click adds a pin');
  await drag({x:100,y:300},{x:180,y:300});await pathPage.waitForTimeout(350);
  const moved=await pins();assert.equal(moved.length,clicked.length,'drag existing pin moves it without adding');
  assert.ok(Math.abs(moved.at(-1).x-clicked.at(-1).x)>.04,'pin drag changes its location');
  await drag({x:100,y:540},{x:180,y:540},true);await pathPage.waitForTimeout(350);
  const shifted=await pins();assert.equal(shifted.length,moved.length+1,'Shift-drag adds a pin');assert.equal(shifted.at(-1).anchor,'','Shift-drag produces a free pin');
  assert.deepEqual(await pathPage.evaluate(()=>window.qaDevices),[]);assert.deepEqual(errors,[]);await pathPage.close();
  console.log(JSON.stringify({result:'PASS',...isolated,pointer:true,panic:true,devices:0}));
} finally {await browser.close();}
