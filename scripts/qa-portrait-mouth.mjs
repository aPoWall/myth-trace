import assert from 'node:assert/strict';
import {chromium} from './qa-browser.mjs';
const origin=(process.env.MYTHTRACE_TEST_ORIGIN||'http://127.0.0.1:18976').replace(/\/$/,'');
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--use-angle=metal','--mute-audio','--autoplay-policy=no-user-gesture-required']});
try {
  const page=await browser.newPage({viewport:{width:1200,height:760}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{window.qaDevices=[]; navigator.mediaDevices.getUserMedia=async c=>{window.qaDevices.push(c);throw new DOMException('No test devices','NotFoundError');};});
  await page.goto(origin+'/?home=1');
  await page.waitForSelector('#entry[data-stage-ready="true"]',{state:'attached'});
  const result=await page.evaluate(async()=>{
    const {bindBeaconScore}=await import('./beacon-score.js');
    const panel=document.querySelector('#music-console').cloneNode(true);document.body.append(panel);
    const choose=panel.querySelector('[data-score-template]');choose.value='portrait';
    const audio=new AudioContext();await audio.resume();
    const original=audio.createOscillator.bind(audio), oscillators=[];
    audio.createOscillator=()=>{
      const osc=original();const item={osc,started:false,ended:false};
      const start=osc.start.bind(osc);osc.start=(...args)=>{item.started=true;return start(...args);};
      osc.addEventListener('ended',()=>{item.ended=true;});oscillators.push(item);return osc;
    };
    const output=audio.createGain();output.connect(audio.destination);
    const score=bindBeaconScore({panel,toggle:document.createElement('button'),session:{async getOutputDestination(){return output;}},
      storage:{getItem(){return null;},setItem(){}},announce(){},stringIsActive:n=>n==='Frame Strings',readGeometry(){return null;}});
    const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    async function start(){panel.querySelector('[data-score-start]').click();await Promise.resolve();await Promise.resolve();}
    const canvas=new Proxy({}, {get:()=>()=>{},set:()=>true});
    let t=performance.now();
    function frame(jaw,id='face:0',dt=40,valid=true,confidence=.95,camera=true){
      t+=dt;
      const face=valid?{id,score:confidence,center:{x:.5,y:.4},features:{mouth:{x:.5,y:.48}},blendshapes:{jawOpen:jaw},lastSeen:t,stale:false}:null;
      score.update(canvas,t,{camera:{active:camera},hands:[],poses:[],faces:face?[face]:[]},null,1200,760);
    }
    const mouth=()=>oscillators.filter(o=>o.started&&Math.abs(o.osc.frequency.value-440)<.01);
    const active=()=>mouth().filter(o=>!o.ended);
    async function ended(item){for(let i=0;i<30&&!item.ended;i++) await wait(50);return item.ended;}
    async function trigger(id='face:0'){
      const count=mouth().length;
      frame(.1,id);frame(.24,id,30);frame(.24,id,160);
      const thresholdQuiet=mouth().length===count;
      frame(.3,id,30);frame(.3,id,119);
      const premature=active().length;
      frame(.3,id,5);
      return {premature,thresholdQuiet, item:mouth().length===count+1 ? mouth().at(-1) : null};
    }
    await start();
    const first=await trigger();
    const reply=score.snapshot().lastReply;
    for(let i=0;i<20;i++) frame(.3,'face:0',50);
    const sustained={count:mouth().length,alive:first.item&&!first.item.ended};
    frame(.05);const closeEnded=first.item&&await ended(first.item);
    const second=await trigger();frame(.3,'face:0',40,false);
    const lostEnded=second.item&&await ended(second.item);
    // An already open replacement face cannot arm a tone until it closes and reopens.
    const beforeReplacement=mouth().length;
    for(let i=0;i<6;i++)frame(.3,'face:1',50);
    const noReplacement=mouth().length===beforeReplacement;
    const third=await trigger('face:1');
    frame(.3,'face:2'); const changedEnded=third.item&&await ended(third.item);
    const fourth=await trigger('face:2');
    score.stringPlayed({midi:48,velocity:1},'C3','Frame Strings',{x:.5,y:.5});
    const stringEnded=fourth.item&&await ended(fourth.item);
    for(let i=0;i<25;i++)frame(.3,'face:2',100);
    const noStringRestart=mouth().length===4;
    const fifth=await trigger('face:2');
    score.stop();const stopEnded=fifth.item&&await ended(fifth.item);
    await start();const beforeResume=mouth().length;
    for(let i=0;i<8;i++)frame(.3,'face:2',50);
    const noResume=mouth().length===beforeResume;
    const sixth=await trigger('face:2');
    for(let i=0;i<5;i++){await wait(100);frame(.3,'face:2',100);}
    const freshAlive=sixth.item&&!sixth.item.ended;
    const watchdogEnded=sixth.item&&await ended(sixth.item);
    const weak=await trigger('face:2');
    frame(.3,'face:2',40,true,.01,true);
    const weakEnded=weak.item&&await ended(weak.item);
    const cameraVoice=await trigger('face:2');
    frame(.3,'face:2',40,true,.95,false);
    const cameraEnded=cameraVoice.item&&await ended(cameraVoice.item);
    let ignored=true;
    for(const mode of ['veil','train','platform']){
      choose.value=mode;choose.dispatchEvent(new Event('change'));
      const count=mouth().length;
      frame(.05);for(let i=0;i<8;i++)frame(.3,'face:2',50);
      ignored&&=mouth().length===count;
    }
    score.stop();panel.remove();await audio.close();
    return {premature:first.premature,thresholdQuiet:first.thresholdQuiet,first:!!first.item,reply,wave:first.item?.osc.type,sustained,closeEnded,lostEnded,noReplacement,changedEnded,stringEnded,noStringRestart,stopEnded,noResume,sixth:!!sixth.item,freshAlive,watchdogEnded,weakEnded,cameraEnded,ignored};
  });
  console.log(JSON.stringify(result));
  assert.equal(result.premature,0,'opening under 120 ms stays silent');
  assert.ok(result.thresholdQuiet,'jawOpen = .24 stays silent');
  assert.ok(result.first,'closed → open creates A4 oscillator');
  assert.equal(result.wave,'sine');
  assert.equal(result.reply?.input,'mouth');assert.equal(result.reply?.note,'A4');
  assert.deepEqual(result.sustained,{count:1,alive:true},'hold maintains exactly one sustained voice');
  for(const key of ['closeEnded','lostEnded','noReplacement','changedEnded','stringEnded','noStringRestart','stopEnded','noResume','sixth','freshAlive','watchdogEnded','weakEnded','cameraEnded','ignored']) assert.ok(result[key],key);
  // X is handled by the real page; stop() above exercises the same public score transport.
  await page.locator('[data-home-tool="light"]').click();
  await page.locator('[data-score-template]').selectOption('portrait');
  await page.locator('[data-score-start]').click();
  await page.locator('[data-music-close]').click();
  await page.locator('#gl').click({position:{x:150,y:280}});
  await page.keyboard.press('x');
  assert.equal((await page.evaluate(()=>window.mythTraceStage.observe('Codex').lightAgent)).active,false);
  assert.deepEqual(await page.evaluate(()=>window.qaDevices),[]);assert.deepEqual(errors,[]);
  console.log('PASS · Portrait mouth A4 threshold/hold, release/loss/identity/string/stop, re-arm, other templates, X, no devices');
} finally {await browser.close();}
