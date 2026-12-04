import { CONFIG, clamp } from './config.js?v=20261204.3';
import { createTrackingEngine } from './tracking.js';
import { createRoomScore, measureRoom, sampleAt, roomPhrases } from './room-score.js?v=20261204.3';
import { createGestureMemory, openGestureCounts } from './room-memory.js?v=20261204.3';
import { openRoomLibrary, createRoomRecorder } from './room-library.js?v=20261204.3';

const el = id => document.getElementById(id);
const video = el('camera'), archive = el('archive'), canvas = el('marks'), ctx = canvas.getContext('2d');
const cfg = CONFIG.roomScore;
const config = {...CONFIG, camera:{...CONFIG.camera,width:cfg.width,height:cfg.height,frameRate:cfg.frameRate}, tracking:{...CONFIG.tracking, poseModel:null, objectOnDemand:true,
  handIntervalMs:cfg.sampleMs, faceIntervalMs:cfg.sampleMs}};
const tracker = createTrackingEngine({video, config, onStatus(info) {
  if (info.active) el('signal').textContent = 'Hands · '+info.handStatus+' / face · '+info.faceStatus;
}});
const localStudy = './assets/room-portrait.mp4';
const blank = {face:null,tips:[],line:[],scene:'field'};
let library, recorder, catalog, studyURL = '', study = [], rows = [], clips = [], selected = 'study';
let replay = null, mediaGeneration = 0, counts;
const memory = {pointer:createGestureMemory(), camera:createGestureMemory()};
const cameraLock='mythtrace-room-camera';
const trackingNow=()=>phase==='recording' || phase==='learning';
let phase = 'idle', generation = 0, reviewGeneration = 0, objectURL = '', duration = 0;
let roomScore = createRoomScore(), live = {...blank}, pointer = null, pointerScore = createRoomScore(), pointerMark = null;
let pendingBuild = false, sseConnected = false, loadedStamp = '', releaseLock = null, cameraLabel = '';
let reviewTime = 0, lastVideoTime = -1, lastMeasured = -Infinity, initReady = false;
const studio = ['localhost','127.0.0.1','[::1]'].includes(location.hostname) || document.documentElement.dataset.liveStudio === 'true';
let publicRevision = '', tickTimer = null;
const clock = seconds => new Date(Math.max(0,seconds)*1000).toISOString().slice(11,19);
const say = text => { el('status').textContent=text; };
const sceneTitle = code => catalog?.scenes[code]?.title || code;
function showButtons() {
  const active = phase !== 'idle';
  el('learn').disabled = active || !initReady;
  el('export-memory').disabled = !initReady;
  el('record').disabled = !initReady || (active && phase!=='learning'); el('device').disabled = active;
  el('stop').disabled = !active || phase === 'stopping';
  el('apply').hidden = !pendingBuild; el('apply').disabled = active || Boolean(recorder?.busy());
  el('status').dataset.rec = String(phase === 'recording');
  el('live').hidden = !trackingNow() || selected === 'live';
  el('build').textContent = (catalog?.edition || 'Studio')+' · '+(studio ? (sseConnected?'live updates':'connecting') : 'public edition')+(pendingBuild?' · build ready':'');
}
async function loadCatalog() {
  const res = await fetch('./room-scenes.json',{cache:'no-store'});
  if (!res.ok) throw Error('Scene catalog unavailable');
  const next = await res.json();
  for (const id of ['field','portrait','trace','hold','pair','release']) {
    if (!next.scenes?.[id]?.title || !/^#[a-f0-9]{6}$/i.test(next.scenes[id].color)) throw Error('Invalid scene catalog');
  }
  if (publicRevision && next.clientRevision !== publicRevision) pendingBuild = true;
  if (!publicRevision) publicRevision = next.clientRevision;
  catalog = next; showButtons(); paint();
}
function updateLibraryView() {
  const options = [new Option('DSCF4882 · face study','study')];
  if (trackingNow()) options.push(new Option('Live room camera','live'));
  rows.sort((a,b) => b.time-a.time);
  for (const take of rows) options.push(new Option(new Date(take.time).toLocaleTimeString()+' · '+clock(take.duration/1000),take.id));
  const select = el('takes'); select.replaceChildren(...options); select.value = selected;
  const archiveBytes = rows.reduce((total,take) => total + take.size, 0);
  el('library-size').textContent = rows.length + (rows.length === 1 ? ' take · ' : ' takes · ')
    + (archiveBytes / 1024 ** 2).toFixed(1) + ' MiB of ' + cfg.libraryBytes / 1024 ** 2 + ' MiB';
  const links = roomPhrases(rows).map(({key, count, parts}) => {
    const button = document.createElement('button');
    button.textContent = key.split(' / ').map(sceneTitle).join(' → ') + ' ×' + count;
    button.title = 'Play the latest occurrence';
    button.onclick = () => void selectTake(parts[0].id, {parts, index:0});
    return button;
  });
  el('patterns').replaceChildren(...(links.length?links:['No three-scene phrase saved yet.']));
}
async function renderMemory() {
  const values=await counts.all();
  const best=values.sort((a,b)=>b.count-a.count);
  const gestures=best.filter(item=>!item.key.includes(' / ')).slice(0,3);
  const phrases=best.filter(item=>item.key.includes(' / ')).slice(0,2);
  el('memory').replaceChildren(...[...gestures,...phrases].map(item=>{
    const row=document.createElement('div');
    row.textContent=item.key+' ×'+item.count;
    return row;
  }));
  if (!values.length) el('memory').textContent='No gestures learned yet.';
}
function remember(source,scene,time) {
  const keys=memory[source](scene,time);
  if (keys.length && counts) void counts.add(source,keys).then(renderMemory).catch(()=>say('Gesture memory could not be saved.'));
}
el('export-memory').onclick=async()=>{
  try {
    const [learned,takes]=await Promise.all([counts.all(),library.list()]);
    const recorded=roomPhrases(takes,Infinity).map(({key,count})=>({key,count}));
    const summary={schema:'mythtrace.gesture-summary',version:1,learned,recorded};
    const url=URL.createObjectURL(new Blob([JSON.stringify(summary,null,2)],{type:'application/json'}));
    const link=document.createElement('a');
    link.href=url;link.download='myth-trace-gesture-summary.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  } catch(error) { say(error.message); }
};
async function refreshHistory() {
  if (!library) return;
  rows = await library.list(); updateLibraryView();
}
function layout(media) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const scale = Math.min(w/(media.videoWidth||1),h/(media.videoHeight||1));
  const width = (media.videoWidth||1)*scale, height=(media.videoHeight||1)*scale;
  return {x:(w-width)/2,y:(h-height)/2,w:width,h:height};
}
function paint() {
  const media = selected === 'live' ? video : archive;
  const w=canvas.clientWidth,h=canvas.clientHeight, dpr=Math.min(devicePixelRatio||1,2);
  if (!w || !h) return;
  if (canvas.width!==Math.round(w*dpr) || canvas.height!==Math.round(h*dpr)) {
    canvas.width=Math.round(w*dpr); canvas.height=Math.round(h*dpr);
  }
  ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
  const sample = selected === 'live' ? live : sampleAt(clips,archive.currentTime*1000);
  const mark = pointerMark || sample || blank;
  const style = catalog?.scenes[mark.scene] || {};
  const title = style.title || 'Room Score';
  if (el('scene').textContent !== title) el('scene').textContent = title;
  if (!media.videoWidth) return;
  const r = layout(media);
  ctx.strokeStyle=style.color || '#b7d0de';ctx.fillStyle=ctx.strokeStyle;ctx.lineWidth=1.5;
  const box=sample?.face;
  if (box) {
    const [x,y,bw,bh]=box;
    ctx.strokeRect(r.x+x*r.w,r.y+y*r.h,bw*r.w,bh*r.h);
    const side=Math.min(155,w*.26,h*.32), sw=media.videoWidth, sh=media.videoHeight;
    const span=Math.min(sw,sh,Math.max(bw*sw,bh*sh)*1.24);
    const cx=((selected==='study')?x+bw/2:1-x-bw/2)*sw, cy=(y+bh/2)*sh;
    const left=clamp(cx-span/2,0,sw-span),top=clamp(cy-span/2,0,sh-span);
    if (span>0 && media.readyState>=2) {
      ctx.save();ctx.translate(w-side-14,14);
      if (selected!=='study') {ctx.translate(side,0);ctx.scale(-1,1);}
      ctx.drawImage(media,left,top,span,span,0,0,side,side);ctx.restore();
      ctx.strokeRect(w-side-14,14,side,side);
    }
  }
  for (const [x,y] of mark.tips || []) ctx.fillRect(r.x+x*r.w-3,r.y+y*r.h-3,6,6);
  if (mark.line?.length>1) {
    ctx.beginPath();mark.line.forEach(([x,y],i)=>{if(i)ctx.lineTo(r.x+x*r.w,r.y+y*r.h);else ctx.moveTo(r.x+x*r.w,r.y+y*r.h);});ctx.stroke();
    if (mark.echoPoint) { const [x,y]=mark.echoPoint;ctx.beginPath();ctx.arc(r.x+x*r.w,r.y+y*r.h,4,0,Math.PI*2);ctx.fill(); }
  }
}
function setReviewTime(time) {
  if (selected==='live' || !duration) return;
  const next=clamp(time,0,Math.max(0,duration-.02)); reviewTime=next;
  if(archive.readyState>=1 && Math.abs(archive.currentTime-next)>.002)archive.currentTime=next;
  el('scrub').value=String(next);el('clock').textContent=clock(next)+' / '+clock(duration);
}
function showEvents(events) {
  const buttons = events.slice(0,35).map(e=>{
    const b=document.createElement('button');b.textContent=clock(e.t/1000)+' '+sceneTitle(e.scene);
    b.onclick=()=>{leavePhrase();setReviewTime(e.t/1000);};return b;
  });
  el('events').replaceChildren(...buttons);
}
function takeCaption() {
  return replay ? 'GESTURE PHRASE / TAKE '+(replay.index+1)+' OF '+replay.parts.length : 'LOCAL TAKE / POINTER PLAYBACK';
}
function leavePhrase() {
  if (!replay) return;
  replay=null;
  el('source').textContent=takeCaption();
}
async function selectTake(id, phrase=null) {
  replay=phrase;
  const rev=++reviewGeneration;
  selected=id; pointerMark=null;pointer=null;
  archive.pause();el('play').disabled=true;el('play').hidden=id==='live';reviewTime=phrase ? phrase.parts[phrase.index].from/1000 : 0;
  video.hidden = id!=='live';archive.hidden=id==='live';
  el('field').dataset.recorded=String(id!=='study');
  el('scrub').disabled=true;el('download').hidden=el('remove').hidden=true;
  el('source').textContent=id==='live'?'LIVE / '+cameraLabel:id==='study'?'DSCF4882 / PERFORMANCE STUDY':takeCaption();
  el('events').replaceChildren();clips=[];duration=0;
  if (objectURL) {URL.revokeObjectURL(objectURL);objectURL='';}
  if(id==='live') {el('clock').textContent='Camera time';el('scrub').value=0;archive.removeAttribute('src');archive.load();}
  else if(id==='study') {mediaGeneration=rev;clips=study;reviewTime=(study.find(s=>s.face)?.t||0)/1000;archive.src=studyURL || localStudy;archive.load();showEvents(study.length?[{t:study.find(s=>s.face)?.t||0,scene:'portrait'}]:[]);}
  else {
    const take=rows.find(t=>t.id===id);if(!take) return selectTake('study');
    const parts=await library.parts(id);if(rev!==reviewGeneration)return;
    clips=parts.flatMap(p=>p.samples);duration=take.duration/1000;
    objectURL=URL.createObjectURL(new Blob(parts.map(p=>p.blob),{type:take.mime}));
    mediaGeneration=rev;archive.src=objectURL;archive.load();el('scrub').max=String(duration);el('scrub').value='0';
    el('download').href=objectURL;el('download').download='myth-trace-'+new Date(take.time).toISOString().replaceAll(':','-')+(take.mime.includes('mp4')?'.mp4':'.webm');
    el('download').hidden=false;el('remove').hidden=phase!=='idle';
    showEvents(take.events);
  }
  el('takes').value=id;showButtons();paint();
}
archive.onloadedmetadata=()=>{
  if (selected==='study') duration=Number.isFinite(archive.duration)?archive.duration:0;
  el('scrub').max=String(duration||1);
};
archive.onseeked=paint;
archive.onloadeddata=()=>{
  if(mediaGeneration!==reviewGeneration || selected==='live' || !archive.currentSrc || archive.currentSrc!==archive.src || archive.readyState<2)return;
  el('play').disabled=false;el('scrub').disabled=false;setReviewTime(reviewTime);paint();
  if (replay) void playArchive();
};
async function playArchive() {
  const rev = reviewGeneration;
  try { await archive.play(); }
  catch (error) { if (rev===reviewGeneration && error.name!=='AbortError') say(error.message); }
}
function nextPhrasePart() {
  const current=replay;
  if (!current) return;
  const next=current.index+1;
  if (next < current.parts.length) {
    void selectTake(current.parts[next].id,{parts:current.parts,index:next});
  } else {
    archive.pause();
    const end=current.parts[current.index].to/1000;
    leavePhrase();
    setReviewTime(end);
  }
}
archive.ontimeupdate=()=>{
  if(mediaGeneration!==reviewGeneration || selected==='live' || archive.paused)return;
  if (replay && archive.currentTime*1000>=replay.parts[replay.index].to) { nextPhrasePart();return; }
  el('scrub').value=String(archive.currentTime);el('clock').textContent=clock(archive.currentTime)+' / '+clock(duration);paint();
};
archive.onplay=()=>{el('play').textContent='Pause take';};
archive.onpause=()=>{el('play').textContent='Play take';};
archive.onended=()=>{if (mediaGeneration===reviewGeneration && archive.ended && replay) nextPhrasePart();};
el('play').onclick=async()=>{
  if(!archive.paused){archive.pause();return;}
  if(archive.ended || archive.currentTime>=duration-.05)setReviewTime(0);
  await playArchive();
};
el('scrub').oninput=e=>{leavePhrase();setReviewTime(Number(e.target.value));};
el('takes').onchange=e=>void selectTake(e.target.value);
el('live').onclick=()=>void selectTake('live');
el('remove').onclick=async()=>{
  const id=selected;
  if (!rows.some(t=>t.id===id) || phase!=='idle') return;
  const remove=async()=>{
    if (!confirm('Remove this saved camera take from this browser?')) return;
    await library.remove(id);
    if (selected===id) await selectTake('study');
    await refreshHistory();
  };
  if (navigator.locks) {
    await navigator.locks.request(cameraLock,{ifAvailable:true},lock=>{
      if (lock) return remove();
      say('Stop room recording or tracking in the other tab before removing a take.');
    });
  } else await remove();
};
canvas.addEventListener('wheel',e=>{
  if(selected==='live')return;
  e.preventDefault();leavePhrase();pointerMark=null;
  setReviewTime(Number(el('scrub').value)+Math.sign(e.deltaY)*Math.max(.09,duration/100));
},{passive:false});
function mouseTip(e) {
  const rect=canvas.getBoundingClientRect(),r=layout(selected==='live'?video:archive);
  return [clamp((e.clientX-rect.left-r.x)/r.w),clamp((e.clientY-rect.top-r.y)/r.h)];
}
function point(e,pinch) {
  pointer={id:'pointer',tip:mouseTip(e),pinch};scheduleTick();
}
canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);pointerScore=createRoomScore();point(e,1);};
canvas.onpointermove=e=>{if(pointer && e.buttons)point(e,1);};
canvas.onpointerup=e=>{point(e,0);pointer.expires=performance.now()+cfg.traceMs;};
canvas.onpointercancel=()=>{pointer=null;pointerMark=null;paint();};
function scheduleTick(delay=0) {
  if (tickTimer === null) tickTimer=setTimeout(tick,delay);
}
document.addEventListener('visibilitychange',()=>{
  clearTimeout(tickTimer);tickTimer=null;
  if (document.hidden && phase!=='idle') void stopRoom('Camera off · tab hidden');
  else if (trackingNow() || pointer) scheduleTick();
});
async function getDevices() {
  const devices=await navigator.mediaDevices?.enumerateDevices()||[];
  const cams=devices.filter(i=>i.kind==='videoinput'&&i.deviceId);
  const s=el('device'), last=s.value;
  s.replaceChildren(new Option('Default camera',''), ...cams.map((c,i)=>new Option(c.label||'Camera '+(i+1),c.deviceId)));
  if([...s.options].some(o=>o.value===last))s.value=last;
}
function tick() {
  tickTimer=null;
  const now=performance.now();
  if (trackingNow()) {
    if (!video.srcObject?.getVideoTracks().some(t=>t.readyState==='live')) {void stopRoom('Camera disconnected');}
    else if (video.readyState>=2 && video.currentTime!==lastVideoTime) {
      lastVideoTime=video.currentTime;lastMeasured=now;
      const frame=tracker.sample(now),measure=measureRoom(frame,now);
      const result=roomScore.sample(measure,now);
      live={...result,face:measure.face,tips:measure.fingers.map(f=>f.tip)};
      remember('camera',result.scene,now);
      if (phase==='recording') recorder.observe(result,measure,now);
    } else if(now-lastMeasured>cfg.maxReviewGapMs) {
      const result=roomScore.sample({face:null,fingers:[]},now);
      live={...blank,scene:'field'};
      remember('camera','field',now);
      if (phase==='recording') recorder.observe({...result,scene:'field'},{face:null,fingers:[]},now);
    }
  }
  if (pointer && !document.hidden) {
    if (pointer.expires && now>pointer.expires) {pointer=null;pointerMark=null;paint();}
    else {
      const p=pointerScore.sample({fingers:[pointer],face:null},now);
      if (p.scene!=='field') remember('pointer',p.scene,now);
      pointerMark={...p,tips:[pointer.tip]};
    }
  }
  if (!document.hidden && ((trackingNow() && selected==='live') || pointer || pointerMark))paint();
  if (trackingNow() || (pointer && !document.hidden)) scheduleTick(document.hidden?cfg.hiddenSampleMs:cfg.sampleMs);
}
function acquireLock() {
  if (!navigator.locks) return Promise.resolve();
  return new Promise((resolve,reject)=>{
    navigator.locks.request(cameraLock,{ifAvailable:true}, lock=>{
      if(!lock){reject(Error('Room camera is already recording in another tab.'));return;}
      return new Promise(unlock=>{releaseLock=unlock;resolve();});
    }).catch(reject);
  });
}
async function startRoom(mode) {
  const alreadyTracking=phase==='learning' && mode==='recording';
  if (!alreadyTracking && phase!=='idle') return;
  const token=++generation;
  phase='starting';showButtons();
  say(alreadyTracking?'Starting short clip…':'Opening camera…');
  try {
    if (!alreadyTracking) {
      await acquireLock();
      if (token!==generation) {releaseLock?.();releaseLock=null;return;}
      const frame=await tracker.startCamera(el('device').value);
      if (token!==generation) return;
      const track=video.srcObject?.getVideoTracks()?.[0];
      if (!track || track.readyState!=='live') throw Error('Camera has no live track.');
      cameraLabel=frame.camera.label||track.label||'camera';
      roomScore=createRoomScore();memory.camera=createGestureMemory();
      lastMeasured=performance.now();lastVideoTime=-1;live={...blank};
    }
    if (mode==='recording') {
      await recorder.start(video.srcObject);
      if (token!==generation) {await recorder.stop();return;}
    }
    phase=mode;scheduleTick();updateLibraryView();await selectTake('live');
    say(mode==='recording'?'REC · '+cameraLabel+' · short clip':'Tracking · '+cameraLabel+' · gesture counts only');
    void getDevices().catch(()=>{});
  } catch(e) {if(token===generation)await stopRoom(e.message);}
}
async function stopRoom(reason='Saved locally') {
  if(phase==='stopping')return;
  ++generation;phase='stopping';showButtons();
  try {await recorder?.stop();}
  finally {
    tracker.stopCamera();releaseLock?.();releaseLock=null;phase='idle';showButtons();el('signal').textContent='';
    await refreshHistory();
    if(selected==='live')await selectTake(rows[0]?.id || 'study');
    else if(rows.some(t=>t.id===selected))el('remove').hidden=false;
    say(reason);const recovery=recorder?.recovery();
    if(recovery){const a=document.createElement('a');a.textContent='Download unsaved fragment';a.href=URL.createObjectURL(recovery.blob);a.download=recovery.name;el('status').append(' ',a);}
  }
}
el('learn').onclick=()=>void startRoom('learning');
el('record').onclick=()=>void startRoom('recording');el('stop').onclick=()=>void stopRoom(phase==='starting'?'Camera request cancelled':'Saved locally');
el('apply').onclick=()=>{if(phase==='idle' && !recorder?.busy())location.reload();};
window.addEventListener('beforeunload',event=>{
  if(phase!=='idle' || recorder?.busy()){event.preventDefault();event.returnValue='';}
});
new ResizeObserver(paint).observe(canvas);
async function boot() {
  const [,samples,film] = await Promise.all([loadCatalog(),fetch('./assets/room-face-study.json').then(r=>r.ok?r.json():[]),fetch(localStudy).then(r=>{if(!r.ok)throw Error('Study unavailable');return r.blob();})]);
  studyURL=URL.createObjectURL(film);
  study=samples;await selectTake('study');
  library=await openRoomLibrary();recorder=createRoomRecorder(library,
    ()=>{if (phase==='recording') void stopRoom('Clip saved · camera off');},
    error=>void stopRoom(error));
  counts=await openGestureCounts();await renderMemory();
  await refreshHistory();initReady=true;void getDevices().catch(()=>{});
  say('Camera off · draw with the pointer to learn gestures.');showButtons();
}
if (studio) {
  const updates=new EventSource('/events');
  updates.onopen=()=>{sseConnected=true;showButtons();};
  updates.onerror=()=>{sseConnected=false;showButtons();};
  updates.addEventListener('heartbeat',e=>{
    if(loadedStamp && loadedStamp!==e.lastEventId) {
      pendingBuild=true;void loadCatalog().catch(e=>say(e.message));
    }
    loadedStamp=e.lastEventId;
  });
  updates.addEventListener('reload',e=>{
    loadedStamp=e.lastEventId;pendingBuild=true;showButtons();void loadCatalog().catch(e=>say(e.message));
  });
} else {
  const refresh = () => { if (catalog && !document.hidden) void loadCatalog().catch(()=>{}); };
  document.addEventListener('visibilitychange', refresh);
  setInterval(refresh, 120000);
}
boot().catch(error=>{say(error.message);showButtons();});
