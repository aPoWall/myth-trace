import assert from 'node:assert/strict';
import {chromium} from './qa-browser.mjs';
const origin=(process.env.MYTHTRACE_TEST_ORIGIN||'http://127.0.0.1:18976').replace(/\/$/,'');
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--use-angle=metal','--mute-audio']});
try {
  const page=await browser.newPage({viewport:{width:1200,height:760}});const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{window.qaDevices=[];navigator.mediaDevices.getUserMedia=async c=>{window.qaDevices.push(c);throw new DOMException('No test devices','NotFoundError');};});
  await page.goto(origin+'/?panel=frame');
  const metrics=await page.evaluate(async()=>{
    const {createFrameOverlayArt}=await import('./frame-overlay-art.js');
    const W=320,H=240, snapshot=document.createElement('canvas');snapshot.width=360;snapshot.height=180;
    const s=snapshot.getContext('2d');
    // Dense coloured, asymmetric pattern makes distortion and reflection measurable.
    for(let y=0;y<180;y+=6)for(let x=0;x<360;x+=6){s.fillStyle=`rgb(${(x*7+y*3)%256},${(x*3+y*11)%256},${(x*13+y*5)%256})`;s.fillRect(x,y,6,6);}
    const frame={bbox:{x:.2,y:.2,w:.6,h:.6}};
    const box={x:64,y:48,right:256,bottom:192};
    function render({fit='cover',mirrored=false,ripple=null,time=1100}={}){
      const canvas=document.createElement('canvas');canvas.width=W;canvas.height=H;
      const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.fillStyle='#17445c';ctx.fillRect(0,0,W,H);
      const art=createFrameOverlayArt();
      art.draw({ctx,width:W,height:H,time,frame,content:{visible:true,mode:'object',phase:'live',bbox:frame.bbox,opacity:1,visualRoute:1,energy:0,fit,cameraSnapshot:snapshot,stringRipple:ripple},objectCrop:{active:true,sourceBBox:{x:0,y:0,w:1,h:1},mirrored}});
      return ctx.getImageData(0,0,W,H).data;
    }
    function diff(a,b){let inside=0,outside=0,total=0,sx=0,sy=0;
      for(let y=0;y<H;y++)for(let x=0;x<W;x++){let i=4*(y*W+x);let d=Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]);
        if(d>2){total++;sx+=x;sy+=y;if(x>=box.x&&x<box.right&&y>=box.y&&y<box.bottom)inside++;else outside++;}}
      return {inside,outside,total,cx:total?sx/total:0,cy:total?sy/total:0};}
    const all=[];
    for(const fit of ['cover','contain'])for(const mirrored of [false,true]){
      const base=render({fit,mirrored});
      const r={x:.3,y:.52,midi:60,velocity:1,at:1000,level:1};
      const live=render({fit,mirrored,ripple:r,time:1120});
      const expired=render({fit,mirrored,ripple:r,time:1851});
      const zero=render({fit,mirrored,ripple:{...r,level:0},time:1120});
      const moved=render({fit,mirrored,ripple:{...r,x:.75},time:1120});
      const note=render({fit,mirrored,ripple:{...r,midi:72},time:1120});
      const later=render({fit,mirrored,ripple:r,time:1400});
      all.push({fit,mirrored,live:diff(base,live),expired:diff(base,expired),zero:diff(base,zero),moved:diff(live,moved),note:diff(live,note),later:diff(live,later),left:diff(base,live),right:diff(base,moved)});
    }
    const mirror=[];
    for (const fit of ['cover','contain']) {
      const a=render({fit,mirrored:false}), b=render({fit,mirrored:true});let error=0,count=0;
      for(let y=85;y<170;y+=3)for(let x=75;x<245;x+=3){const i=4*(y*W+x),j=4*(y*W+(319-x));for(let c=0;c<3;c++){error+=Math.abs(a[i+c]-b[j+c]);count++;}}
      mirror.push({fit,meanError:error/count,difference:diff(a,b).inside});
    }
    return {all,mirror};
  });
  for(const check of metrics.mirror){assert.ok(check.difference>100,`${check.fit} camera actually mirrors`);assert.ok(check.meanError<3,`${check.fit} mirrored snapshot is not correctly reflected: ${check.meanError}`);}
  for(const item of metrics.all){
    assert.ok(item.live.inside>30,`${item.fit}/${item.mirrored} ripple changes camera pixels`);
    assert.equal(item.live.outside,0,`${item.fit}/${item.mirrored} effect escapes frame`);
    assert.equal(item.expired.total,0,`${item.fit}/${item.mirrored} effect ends after 850ms`);
    assert.equal(item.zero.total,0,`${item.fit}/${item.mirrored} level zero is original`);
    assert.ok(item.moved.total>30,`${item.fit}/${item.mirrored} reacts to position`);
    assert.ok(item.right.cx>item.left.cx+15,`${item.fit}/${item.mirrored} ripple position follows the frame`);
    assert.ok(item.note.total>10,`${item.fit}/${item.mirrored} reacts to pitch`);
    assert.ok(item.later.total>30,`${item.fit}/${item.mirrored} changes with time`);
  }
  const slider=page.locator('[data-frame-ripple]');await slider.waitFor({state:'visible'});
  assert.equal(await slider.getAttribute('min'),'0');assert.equal(await slider.getAttribute('max'),'100');
  await slider.fill('37');assert.equal(await slider.inputValue(),'37');
  await page.reload();await slider.waitFor({state:'visible'});assert.equal(await slider.inputValue(),'37','ripple level persists after reload');
  await slider.fill('0');await page.reload();await slider.waitFor({state:'visible'});assert.equal(await slider.inputValue(),'0','zero persists after reload');
  assert.deepEqual(await page.evaluate(()=>window.qaDevices),[]);assert.deepEqual(errors,[]);
  console.log(JSON.stringify({result:'PASS',metrics,devices:0,persisted:[37,0]}));
} finally {await browser.close();}
