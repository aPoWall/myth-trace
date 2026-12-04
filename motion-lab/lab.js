import {classifyStroke} from './stroke.js';
const pad=document.querySelector('svg'), trace=pad.querySelector('[data-trace]'), guide=pad.querySelector('[data-guide]');
const result=document.querySelector('output');
let points=[], pointer=null;
function draw() { trace.setAttribute('points', points.map(p=>p.x.toFixed(1)+','+p.y.toFixed(1)).join(' ')); }
function point(e) {
  const pos=new DOMPoint(e.clientX,e.clientY).matrixTransform(pad.getScreenCTM().inverse());
  points.push(pos);
}
function report() {
  draw();
  const kind=classifyStroke(points);
  result.value=kind==='Orbit'?'Orbit · closed contour':kind==='Sweep'?'Sweep · direct line':'Unresolved · try one continuous stroke';
  pad.dataset.result=kind;
}
pad.onpointerdown=e=>{
  if(pointer!==null || e.button!==0)return;
  pointer=e.pointerId;pad.setPointerCapture(pointer);points=[];point(e);draw();result.value='Tracing…';
};
pad.onpointermove=e=>{if(e.pointerId===pointer){point(e);draw();}};
pad.onpointerup=e=>{if(e.pointerId===pointer){point(e);pointer=null;report();}};
pad.onpointercancel=()=>{pointer=null;points=[];draw();result.value='Stroke cancelled';};
for(const button of document.querySelectorAll('[data-example]')) button.onclick=()=>{
  if(pointer!==null)return;
  const orbit=button.dataset.example==='Orbit';
  points=Array.from({length:54},(_,i)=>{const a=i/53;return orbit?{x:230+94*Math.cos(2*Math.PI*a),y:135+78*Math.sin(2*Math.PI*a)}:{x:90+290*a,y:200-134*a};});
  guide.textContent=button.dataset.example+' specimen';report();
};
