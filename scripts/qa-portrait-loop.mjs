import assert from 'node:assert/strict';
import {chromium} from './qa-browser.mjs';
const origin=(process.env.MYTHTRACE_TEST_ORIGIN||'http://127.0.0.1:18976').replace(/\/$/,'');
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--mute-audio','--use-angle=metal','--autoplay-policy=no-user-gesture-required']});
try {
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
    const qa=window.loopQA={requests:[],tracks:[],outputs:[]};
    const connect=AudioNode.prototype.connect;
    AudioNode.prototype.connect=function(target,...args){
      const out=connect.call(this,target,...args);
      if(this.context instanceof AudioContext && target instanceof AudioDestinationNode){const meter=this.context.createAnalyser();connect.call(this,meter);qa.outputs.push(meter);}
      return out;
    };
    qa.amplitude=hz=>Math.max(0,...qa.outputs.map(meter=>{const a=new Float32Array(meter.fftSize);meter.getFloatTimeDomainData(a);let re=0,im=0;for(let i=0;i<a.length;i++){let p=2*Math.PI*hz*i/meter.context.sampleRate;re+=a[i]*Math.cos(p);im+=a[i]*Math.sin(p);}return 2*Math.hypot(re,im)/a.length;}));
    navigator.mediaDevices.enumerateDevices=async()=>[{deviceId:'qa-mic',groupId:'qa-mic',kind:'audioinput',label:'QA microphone'}];
    navigator.mediaDevices.getUserMedia=async c=>{
      qa.requests.push(c);
      if(c.video||c.audio?.deviceId?.exact!=='qa-mic')throw new DOMException('Invalid test input','NotFoundError');
      const ctx=new AudioContext(),osc=ctx.createOscillator(),gain=ctx.createGain(),dst=ctx.createMediaStreamDestination();
      osc.frequency.value=317;gain.gain.value=.22;osc.connect(gain).connect(dst);osc.start();await ctx.resume();
      const track=dst.stream.getAudioTracks()[0];Object.defineProperty(track,'label',{value:'QA microphone'});
      const stop=track.stop.bind(track);track.stop=()=>{if(track.readyState!=='ended'){stop();osc.stop();void ctx.close();}};
      const settings=track.getSettings.bind(track);track.getSettings=()=>({...settings(),deviceId:'qa-mic'});
      qa.tracks.push(track);return dst.stream;
    };
  });
  await page.goto(origin+'/?panel=light');
  const score=page.locator('[data-score-template]'), mouth=page.locator('[data-score-mouth-voice]');
  await score.selectOption('portrait');
  await mouth.uncheck();
  assert.match(await page.locator('[data-score-movement-hint]').textContent(),/light only/i);
  await page.reload();
  await mouth.waitFor({state:'visible'});
  assert.equal(await mouth.isChecked(),false,'mouth voice off survives reload');
  await mouth.check();
  await page.reload();
  await mouth.waitFor({state:'visible'});
  assert.equal(await mouth.isChecked(),true,'mouth voice on survives reload');
  assert.deepEqual(await page.evaluate(()=>window.loopQA.requests),[]);
  await page.locator('[data-score-start]').click();
  await page.locator('#music-console [data-loop-open]').click();
  const panel=page.locator('#voice-looper'), device=panel.locator('[data-loop-device]'), record=panel.locator('[data-loop-record]');
  await panel.waitFor();await device.locator('option',{hasText:'QA microphone'}).waitFor({state:'attached'});await device.selectOption({label:'QA microphone'});
  assert.deepEqual(await page.evaluate(()=>window.loopQA.requests),[],'opening does not request mic');
  await record.click();
  await page.locator('#voice-looper[data-phase="recording"]').waitFor({state:'attached'});
  await page.waitForFunction(()=>document.querySelector('[data-score-movement-hint]').textContent.includes('Voice Loop is recording'));
  assert.match(await panel.locator('[data-loop-mix]').innerText(),/Portrait halo · −12 dB/);
  await page.waitForTimeout(1000);
  await record.click();
  await page.locator('#voice-looper[data-layers="1"][data-playing="true"]').waitFor({state:'attached'});
  await page.waitForFunction(()=>window.loopQA.amplitude(317)>.008);
  await page.waitForFunction(()=>/hold A4/i.test(document.querySelector('[data-score-movement-hint]').textContent));
  await record.click();
  await page.waitForFunction(()=>document.querySelector('[data-score-movement-hint]').textContent.includes('Voice Loop is recording'));
  await page.locator('#voice-looper[data-layers="2"][data-playing="true"]').waitFor({state:'attached'});
  await page.waitForFunction(()=>window.loopQA.amplitude(317)>.008);
  assert.match(await panel.locator('[data-loop-mix]').innerText(),/Portrait halo · −6 dB/);
  const requests=await page.evaluate(()=>window.loopQA.requests);
  assert.equal(requests.length,2,'record and overdub acquire one fake mic each');
  assert.ok(requests.every(c=>!c.video&&c.audio.deviceId.exact==='qa-mic'));
  assert.match(await page.locator('[data-score-movement-hint]').textContent(),/hold A4/i,'playback is not treated as recording');
  // Exercise the score itself with synthetic fresh face samples and real AudioNodes.
  const synthetic=await page.evaluate(async()=>{
    const {bindBeaconScore}=await import('./beacon-score.js');
    const panel=document.querySelector('#music-console').cloneNode(true);document.body.append(panel);
    panel.querySelector('[data-score-template]').value='portrait';
    const checkbox=panel.querySelector('[data-score-mouth-voice]');
    const ac=new AudioContext();await ac.resume();const destination=ac.createGain();destination.connect(ac.destination);
    const oscs=[];const create=ac.createOscillator.bind(ac);
    ac.createOscillator=()=>{const osc=create();const item={osc,started:false,ended:false};const start=osc.start.bind(osc);osc.start=(...a)=>{item.started=true;return start(...a);};osc.addEventListener('ended',()=>item.ended=true);oscs.push(item);return osc;};
    const score=bindBeaconScore({panel,toggle:document.createElement('button'),session:{async getOutputDestination(){return destination;}},storage:{getItem(){return null;},setItem(){}},announce(){},stringIsActive(){return false;},readGeometry(){return null;}});
    panel.querySelector('[data-score-start]').click();await Promise.resolve();await Promise.resolve();
    let t=performance.now(), ellipses=0;
    const ctx=new Proxy({}, {
      get:(canvas,key)=>key==='stroke' ? ()=>{if(canvas.strokeStyle==='#10151a') ellipses++;} : ()=>{},
    });
    const frame=jaw=>{t+=50;score.update(ctx,t,{camera:{active:true},hands:[],poses:[],faces:[{id:'one',score:.95,center:{x:.5,y:.4},features:{mouth:{x:.5,y:.48}},blendshapes:{jawOpen:jaw},lastSeen:t}]},null,1280,800);};
    const open=()=>{frame(.05);for(let i=0;i<6;i++)frame(.4);};
    const a4=()=>oscs.filter(x=>x.started&&Math.abs(x.osc.frequency.value-440)<.01);
    const set=value=>{checkbox.checked=value;checkbox.dispatchEvent(new Event('change'));};
    set(false);let mark=ellipses;open();const off={notes:a4().length,light:ellipses>mark};
    set(true);const before=a4().length;for(let i=0;i<8;i++)frame(.4);const noHeldAfterEnable=a4().length===before;
    open();const enabled=a4().length===before+1;
    const voice=a4().at(-1);
    score.setVoiceCapture(true);
    const wait=ms=>new Promise(r=>setTimeout(r,ms));
    for(let i=0;i<20&&!voice.ended;i++)await wait(50);
    const captureStopped=voice.ended;
    mark=ellipses;const beforeCapture=a4().length;open();const capture={notes:a4().length-beforeCapture,light:ellipses>mark};
    score.setVoiceCapture(false);for(let i=0;i<8;i++)frame(.4);const noHeldAfterCapture=a4().length===beforeCapture;
    open();const resumed=a4().length===beforeCapture+1;
    const pref=score.preferences();score.stop();panel.remove();await ac.close();
    return {off,noHeldAfterEnable,enabled,captureStopped,capture,noHeldAfterCapture,resumed,pref};
  });
  assert.deepEqual(synthetic.off,{notes:0,light:true},'disabled voice retains mouth light but not A4');
  assert.ok(synthetic.noHeldAfterEnable&&synthetic.enabled,'enabling needs close and fresh opening');
  assert.ok(synthetic.captureStopped,'recording silences existing A4');
  assert.deepEqual(synthetic.capture,{notes:0,light:true},'recording retains mouth light but not A4');
  assert.equal(synthetic.pref.mouthVoice,true);
  assert.ok(synthetic.noHeldAfterCapture&&synthetic.resumed,'after recording wait for a new mouth gesture');
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({result:'PASS',recording:true,overdub:true,playback317:true,requests:requests.length,synthetic}));
} finally {await browser.close();}
