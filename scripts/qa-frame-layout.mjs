import assert from 'node:assert/strict';
import {chromium} from './qa-browser.mjs';
const origin=(process.env.MYTHTRACE_TEST_ORIGIN||'http://127.0.0.1:18976').replace(/\/$/,'');
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--use-angle=metal','--mute-audio','--autoplay-policy=no-user-gesture-required']});
try {
  const page=await browser.newPage({viewport:{width:1100,height:720}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
    window.qaDevices=[];window.qaOscillators=0;
    navigator.mediaDevices.getUserMedia=async c=>{window.qaDevices.push(c);throw new DOMException('No test devices','NotFoundError');};
    const start=OscillatorNode.prototype.start;OscillatorNode.prototype.start=function(...args){window.qaOscillators++;return start.apply(this,args);};
  });
  await page.goto(origin+'/?panel=frame');
  const framePanel=page.locator('#frame-console'), toggle=page.locator('[data-frame-strings]');
  const wireDraw=page.locator('[data-frame-strings-draw]'), status=page.locator('[data-frame-strings-status]');
  const undo=page.locator('[data-frame-strings-undo]'),redo=page.locator('[data-frame-strings-redo]');
  const kosKey='mythtrace.beacon-strings.v1';
  const kosBefore=await page.evaluate(key=>{const sentinel=JSON.stringify({view:'scan',mix:{hands:false,air:true,particles:false},marker:'QA independent layout'});localStorage.setItem(key,sentinel);return sentinel;},kosKey);
  const hasWire=()=>page.evaluate(()=>{const value=JSON.parse(localStorage.getItem('mythtrace.frame-strings.layout.v1'));return value.edges.some(([a,b])=>(a==='a'&&b==='n1')||(b==='a'&&a==='n1'));});
  async function makeFrame(){
    await framePanel.waitFor({state:'visible'});
    assert.equal(await toggle.getAttribute('aria-pressed'),'false','Frame Strings must boot silent');
    await page.locator('[data-frame-draw]').click();
    const b=await page.locator('#stage').boundingBox();
    await page.mouse.move(b.x+b.width*.2,b.y+b.height*.2);await page.mouse.down();
    await page.mouse.move(b.x+b.width*.8,b.y+b.height*.8,{steps:10});await page.mouse.up();
    await page.waitForFunction(()=>window.mythTraceStage.observe('Codex').frame.phase==='placed');
    await page.keyboard.press('g');await toggle.click();
    assert.equal(await toggle.getAttribute('aria-pressed'),'true');
    return b;
  }
  async function closePanel(){if(await framePanel.isVisible())await page.locator('[data-frame-close]').click();}
  async function openPanel(){if(await framePanel.isHidden())await page.keyboard.press('g');await framePanel.waitFor();}
  const pos=(box,x,y)=>({x:box.x+box.width*(.2+.6*x),y:box.y+box.height*(.2+.6*y)});
  async function drawNew(box){
    await wireDraw.click();await closePanel();
    const a=pos(box,.23,.25),n=pos(box,.08,.82);
    await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(n.x,n.y,{steps:14});await page.mouse.up();
    await openPanel();assert.equal(await undo.isEnabled(),true,'new wire recorded in history');
    await wireDraw.click();await closePanel();
  }
  async function strikeNew(box){
    const p=pos(box,.155,.535);await page.mouse.click(p.x,p.y);
    await page.waitForFunction(()=>/A[–:-]N1/i.test(document.querySelector('[data-frame-strings-status]').textContent),null,{timeout:3000});
    return (await status.textContent()).trim();
  }
  let box=await makeFrame();await drawNew(box);
  assert.equal(await hasWire(),true,'new wire persisted');
  const first=await strikeNew(box);assert.match(first,/^[A-G][♯♭]?\d+\s*·\s*A[–:-]N1/i);
  await page.reload();await framePanel.waitFor();
  assert.equal(await toggle.getAttribute('aria-pressed'),'false');assert.equal(await page.evaluate(()=>window.qaOscillators),0,'reload must not start audio');
  box=await makeFrame();await closePanel();
  const restored=await strikeNew(box);assert.equal(restored.split(' · ')[0],first.split(' · ')[0],'restored wire retains pitch');
  await openPanel();assert.ok(await undo.isEnabled(),'restored layout can be undone');await undo.click();
  await page.reload();await framePanel.waitFor();assert.equal(await toggle.getAttribute('aria-pressed'),'false');
  assert.equal(await hasWire(),false,'undo survives reload');
  box=await makeFrame();await openPanel();assert.ok(await redo.isEnabled(),'redo remains available after reloading the undone edit');await redo.click();
  await page.reload();await framePanel.waitFor();assert.equal(await toggle.getAttribute('aria-pressed'),'false');
  assert.equal(await hasWire(),true,'redo survives reload');
  box=await makeFrame();await closePanel();const redone=await strikeNew(box);
  assert.equal(redone.split(' · ')[0],first.split(' · ')[0],'redo survives reload with same pitch');
  assert.equal(await page.evaluate(key=>localStorage.getItem(key),kosKey),kosBefore,'Frame edits do not change Kosmodrom storage');
  assert.deepEqual(await page.evaluate(()=>window.qaDevices),[]);assert.deepEqual(errors,[]);
  console.log(JSON.stringify({result:'PASS',first,restored,redone,kosmodromUnchanged:true,silentBoot:true,devices:0}));
} finally {await browser.close();}
