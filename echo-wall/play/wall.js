// MythTrace · Echo Wall – ambient ink field for the wall projector.
// TRACKED: MediaPipe Pose lite in a worker (wall-worker.js), up to two people at ~15 Hz: 33 points each and a 384×216 mask.
//   Body: silhouette and outline from the mask; chest from shoulders and hips; hands from index and wrist points.
//   Face: pose points 0–10 (nose, eyes, ears, mouth corners), drawn as eyes, mouth and head oval; no second model.
//   Sound: Web Audio analyser on the chosen microphone, four adaptive bands, noise gate, onsets. Nothing leaves the browser.
// LAYERS, in priority (CONFIG.mix): heart › thread › trace › echo › sparks › rings. A present layer ducks the ones after it.
//   Sparks fly outward and fade at the screen edge, rings fade as they grow; the field keeps flowing underneath.
import { CONFIG, clamp } from './wall-config.js';
import { createEcho } from './wall-echo.js';
// The settings panel is optional: a copy of the wall without wall-panel.js keeps playing, only Shift does nothing.
const { createPanel } = await import('./wall-panel.js').catch(() => ({}));

const $ = id => document.getElementById(id);
const canvas = $('field'), video = $('video');
const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
const R = CONFIG.render;
// Landing background: half resolution, 30 fps. Set before the first resize.
const DEMO = new URLSearchParams(location.search).get('demo') === '1';

const state = {
  memory: R.memory.initial, ghost: R.ghostInitial, mirror: localStorage.getItem('mythtrace.wall.mirror') !== '0', scene: -1, sceneAt: -1e9,
  palette: 0, paletteFrom: 0, paletteAt: -1e9, drift: false, driftAt: 0,
  rings: [], kick: 0, body: 0, idle: 1, lastBodyAt: -1e9,
  pointer: { x: .5, y: .5, speed: 0, at: -1e9 }, fps: 0, errors: [],
  quality: +(localStorage.getItem('mythtrace.wall.quality') ?? CONFIG.defaultQuality),
  chroma: +(localStorage.getItem('mythtrace.wall.chroma') ?? 0),
  branches: localStorage.getItem('mythtrace.wall.branches') !== '0',
  branchOff: new Set(JSON.parse(localStorage.getItem('mythtrace.wall.branchoff') || '[]')),
  trail: +(localStorage.getItem('mythtrace.wall.trail') ?? CONFIG.effects.defaultTrail),
  line: +(localStorage.getItem('mythtrace.wall.line') ?? CONFIG.effects.defaultLine),
  cam: { res: +(localStorage.getItem('mythtrace.wall.camres') ?? CONFIG.camera.defaultResolution), fps: +(localStorage.getItem('mythtrace.wall.camfps') ?? CONFIG.camera.defaultRate) },
  faces: [0, 1].map(() => ({ eL: { x: .5, y: .5 }, eR: { x: .5, y: .5 }, mL: { x: .5, y: .5 }, mR: { x: .5, y: .5 }, head: { x: .5, y: .5, r: .1 }, amt: 0 })), traceFace: null,
  mixK: Object.fromEntries(CONFIG.mix.order.map(k => [k, 1])),
  confident: false, seenSince: -1e9, missSince: -1e9, heartTrail: [{ x: .5, y: .5 }, { x: .5, y: .5 }], traceSnap: false,
  // score branches
  presentSince: -1e9, stillSince: -1e9, absentSince: 0, torso: { x: .5, y: .5, h: .3, speed: 1 },
  heart: 0, calm: 0, trace: 0, traceUntil: -1e9, meetQueue: [],
  sparks: [], sparkAt: 0, chest2: null, thread: 0, voiceAt: -1e9, quietAt: 0, quietSince: 0, phraseAt: -1e9, phrasePeak: 0, phraseDone: false,
};
const pick = (list, i) => list[clamp(i | 0, 0, list.length - 1)];
const BRANCH_KEYS = Object.keys(CONFIG.branches).filter(k => CONFIG.branches[k]?.name);   // Shift+1…7 in this order
// Branch thresholds live in a working copy: CONFIG stays the template, the settings panel edits BR.
const BR = JSON.parse(JSON.stringify(CONFIG.branches));
const pathGet = (o, k) => k.split('.').reduce((a, x) => a?.[x], o);
const pathSet = (o, k, v) => { const ks = k.split('.'), last = ks.pop(); ks.reduce((a, x) => a[x], o)[last] = v; };
// Own versions: scene rows per scene name, branch rows once. `live` is what plays, `saved` what survives a reload.
const TUNE_KEY = 'mythtrace.wall.tune';
const tune = { saved: { scenes: {}, branches: {}, audio: {}, ...JSON.parse(localStorage.getItem(TUNE_KEY) || '{}') } };
CONFIG.sceneFormerNames.forEach((old, i) => {
  const own = tune.saved.scenes[old], name = CONFIG.scenes[i]?.name;
  if (own && name) { tune.saved.scenes[name] = { ...own, ...tune.saved.scenes[name] }; delete tune.saved.scenes[old]; localStorage.setItem(TUNE_KEY, JSON.stringify(tune.saved)); }
});
tune.live = JSON.parse(JSON.stringify(tune.saved));
for (const [k, v] of Object.entries(tune.live.branches)) if (pathGet(BR, k) !== undefined) pathSet(BR, k, v);

// Live look: scene numbers ease toward their target every frame.
const LOOK_KEYS = ['memory', 'flow', 'bassFlow', 'edgeInk', 'motionInk', 'bloom', 'exposure', 'grain', 'ghost', 'wanderers', 'ambientFloor', 'ringSpeed'];
const look = { memory: R.memory.initial, flow: R.flow, bassFlow: R.bassFlow, edgeInk: R.edgeInk, motionInk: R.motionInk, bloom: R.bloom,
  exposure: R.exposure, grain: R.grain, ghost: R.ghostInitial, wanderers: R.wanderers, ambientFloor: R.ambientFloor, ringSpeed: R.ringSpeed };
const target = { ...look };

// ───────────────────────── GL
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
function fail(msg) { state.errors.push(msg); hud(); }
if (!gl) throw fail('WebGL2 is not available');
const halfFloat = !!gl.getExtension('EXT_color_buffer_float');
gl.getExtension('OES_texture_float_linear');

const VERT = `#version 300 es
in vec2 aPos; out vec2 vUv;
void main(){ vUv = aPos*.5+.5; gl_Position = vec4(aPos,0.,1.); }`;

const NOISE = `
vec3 hash3(vec3 p){ p = vec3(dot(p,vec3(127.1,311.7,74.7)), dot(p,vec3(269.5,183.3,246.1)), dot(p,vec3(113.5,271.9,124.6)));
  return -1.+2.*fract(sin(p)*43758.5453123); }
float gnoise(vec3 p){ vec3 i=floor(p), f=fract(p); vec3 u=f*f*(3.-2.*f);
  return mix(mix(mix(dot(hash3(i),f), dot(hash3(i+vec3(1,0,0)),f-vec3(1,0,0)),u.x),
                 mix(dot(hash3(i+vec3(0,1,0)),f-vec3(0,1,0)), dot(hash3(i+vec3(1,1,0)),f-vec3(1,1,0)),u.x),u.y),
             mix(mix(dot(hash3(i+vec3(0,0,1)),f-vec3(0,0,1)), dot(hash3(i+vec3(1,0,1)),f-vec3(1,0,1)),u.x),
                 mix(dot(hash3(i+vec3(0,1,1)),f-vec3(0,1,1)), dot(hash3(i+vec3(1,1,1)),f-vec3(1,1,1)),u.x),u.y),u.z); }
float fbm(vec3 p){ return gnoise(p)*.6 + gnoise(p*2.03+7.1)*.3 + gnoise(p*4.01+3.3)*.1; }
vec2 curl(vec2 p, float t){ float e=.02;
  float a=fbm(vec3(p+vec2(0,e),t)), b=fbm(vec3(p-vec2(0,e),t)), c=fbm(vec3(p+vec2(e,0),t)), d=fbm(vec3(p-vec2(e,0),t));
  return vec2(a-b, -(c-d))/(2.*e); }
float hash12(vec2 p){ vec3 p3=fract(vec3(p.xyx)*.1031); p3+=dot(p3,p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }`;

const CAM = `
uniform vec2 uCover; uniform float uMirror;
vec2 camUV(vec2 uv){ vec2 m = vec2(mix(uv.x, 1.-uv.x, uMirror), 1.-uv.y); return .5 + (m-.5)*uCover; }`;

const SIM = `#version 300 es
#define R_EMIT_BASE ${R.emitBase.toFixed(3)}
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uPrev, uMask, uMaskPrev;
uniform vec2 uRes, uMaskTexel; uniform float uTime, uDt, uDecay, uSedDecay, uBody, uLevel, uKick, uFresh;
uniform vec4 uBands; uniform vec3 uA, uB, uC;
uniform vec4 uEmit[6];
uniform float uFlow, uBassFlow, uPush, uSwirl, uEdgeInk, uMotionInk, uVoid;
uniform sampler2D uEchoMask; uniform float uEchoAmt, uEchoScale; uniform vec2 uEchoShift;
${NOISE}${CAM}
void main(){
  vec2 uv = vUv; float asp = uRes.x/uRes.y; vec2 p = vec2(uv.x*asp, uv.y);
  float t = uTime;
  // flow: slow curl field, bass widens the stroke
  vec2 vel = curl(p*1.4, t*.045) * (uFlow + uBassFlow*uBands.x + uFlow*uLevel);
  // body: mask gradient pushes ink outward, a halo forms around the figure
  vec2 cu = camUV(uv);
  float inside = step(0., cu.x)*step(cu.x,1.)*step(0.,cu.y)*step(cu.y,1.);
  float m = texture(uMask, cu).r * uBody * inside;
  float mp = texture(uMaskPrev, cu).r * uBody * inside;
  vec2 dx = vec2(uMaskTexel.x*2., 0.), dy = vec2(0., uMaskTexel.y*2.);
  vec2 g = vec2(texture(uMask, cu+dx).r - texture(uMask, cu-dx).r, texture(uMask, cu-dy).r - texture(uMask, cu+dy).r) * uBody * inside;
  if (uMirror > .5) g.x = -g.x;
  vel -= g * uPush * (1. + uBands.y*2.);
  // emitters (hands, pointer, idle wanderers) swirl the medium
  for (int i=0;i<6;i++){ vec4 e = uEmit[i]; if (e.z <= 0.) continue;
    vec2 d = p - vec2(e.x*asp, e.y); float f = exp(-dot(d,d)/(e.w*e.w*4.));
    vel += vec2(-d.y, d.x) * exp(-dot(d,d)/.012) * uSwirl * e.z * 6.; }
  // onset kick: brief outward breath from the centre
  vel += (uv-.5) * uKick * .003;
  vec2 src = uv - vec2(vel.x/asp, vel.y);
  vec4 prev = texture(uPrev, src);
  vec2 tx = 1./uRes;
  vec4 blur = (texture(uPrev, src+vec2(tx.x,0))+texture(uPrev, src-vec2(tx.x,0))+texture(uPrev, src+vec2(0,tx.y))+texture(uPrev, src-vec2(0,tx.y)))*.25;
  prev = mix(prev, blur, .05);
  vec3 col = prev.rgb * uDecay;
  float sed = prev.a * uSedDecay;
  // ink colour drifts through the palette; mids pull toward the third ink
  float n = fbm(vec3(p*1.1, t*.03))*.5+.5;
  vec3 ink = mix(uA, uB, smoothstep(.32, .72, n));
  ink = mix(ink, uC, clamp(uBands.z*.7, 0., .8));
  float edge = smoothstep(.08, .45, length(g));
  float motion = smoothstep(.15, .7, abs(m-mp)) * uFresh;
  float energy = .25 + uLevel*.9 + uBands.x*.6;
  vec3 add = ink * edge * uEdgeInk * energy * uDt*60.;
  add += mix(uC, uA, .4) * motion * uMotionInk * (.35+uLevel);
  for (int i=0;i<6;i++){ vec4 e = uEmit[i]; if (e.z <= 0.) continue;
    vec2 d = p - vec2(e.x*asp, e.y); float r2 = dot(d,d);
    float core = exp(-r2/(e.w*e.w));
    add += mix(uC, ink, .35) * core * e.z * (R_EMIT_BASE + uBands.w*.22 + uLevel*.12) * uDt*60.; }
  // echo: the silhouette of a past moment returns with its sound, in the third ink
  if (uEchoAmt > 0.) {
    vec2 ec = .5 + (cu - .5 - uEchoShift) / uEchoScale;
    float ein = step(0., ec.x)*step(ec.x,1.)*step(0.,ec.y)*step(ec.y,1.);
    vec2 eg = vec2(texture(uEchoMask, ec+dx).r - texture(uEchoMask, ec-dx).r, texture(uEchoMask, ec-dy).r - texture(uEchoMask, ec+dy).r) * ein;
    float ee = smoothstep(.06, .4, length(eg));
    float ef = texture(uEchoMask, ec).r * ein;
    add += mix(uB, uC, .2 + .15*sin(t*.7)) * (ee * .4 + ef * .03) * uEchoAmt * uDt*60.;
  }
  col += add;
  // compressor: bright ink burns off faster, the field never whites out
  col /= 1. + dot(col, vec3(.3333)) * .06;
  col *= 1. - m*uVoid*(.6+uBands.x);
  sed = max(sed, clamp(dot(add, vec3(.33))*1.6, 0., 1.));
  o = vec4(min(col, vec3(6.)), clamp(sed, 0., 1.));
}`;

const SHOW = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uState, uMask, uVideo;
uniform vec2 uRes; uniform float uTime, uKick, uExposure, uBloom, uGrain, uGhost, uBody, uHasVideo;
uniform vec4 uBands; uniform vec3 uBg, uA, uB, uC; uniform vec4 uRing[4];
uniform float uChroma, uTrace, uThreadAmt, uThreadSag, uThreadWobble, uLine; uniform vec4 uThread; uniform vec4 uSpark[16], uSparkT[16]; uniform vec4 uHeart, uHeartTrail[2]; uniform vec3 uHeartCore, uHeartFlame; uniform float uHeartBpm;
uniform sampler2D uTraceMask;
uniform vec4 uFace[9]; uniform vec3 uFaceOpen; uniform float uFaceEye;
${NOISE}${CAM}
float segd(vec2 p, vec2 a, vec2 b){ vec2 s = b-a; float h = clamp(dot(p-a, s)/max(dot(s, s), 1e-8), 0., 1.); return length(p - a - s*h); }
// face i: eyes as almonds with pupils, a mouth whose lower lip opens with the voice, a soft head oval. Slot 2 is the trace.
float face(vec2 p, int i, float asp){
  vec4 E = uFace[i*3], M = uFace[i*3+1], H = uFace[i*3+2];
  if (H.w <= .001) return 0.;
  vec2 a = vec2(asp, 1.), el = E.xy*a, er = E.zw*a, ml = M.xy*a, mr = M.zw*a, hc = H.xy*a;
  float ed = max(distance(el, er), 1e-3), lw = ed*.05*uLine, ink = 0., op = uFaceOpen[i];
  vec2 ax = (er-el)/ed, up = vec2(-ax.y, ax.x); if (up.y < 0.) up = -up;
  float rx = ed*uFaceEye, ry = rx*.42;
  for (int k=0;k<2;k++){ vec2 q = p - (k==0 ? el : er); vec2 l = vec2(dot(q, ax)/rx, dot(q, up)/ry);
    float d = abs(length(l) - 1.)*ry; ink += exp(-d*d/(lw*lw)) + exp(-dot(q, q)/(rx*rx*.08))*1.1; }
  vec2 mc = (ml+mr)*.5, mu = mc + up*ed*.04, md = mc - up*ed*(.06 + op);
  float dm = min(min(segd(p, ml, mu), segd(p, mu, mr)), min(segd(p, ml, md), segd(p, md, mr)));
  ink += exp(-dm*dm/(lw*lw))*(.9 + op*2.);
  vec2 hq = p - hc; float dh = abs(length(vec2(dot(hq, ax)/(H.z*.86), dot(hq, up)/(H.z*1.12))) - 1.)*H.z;
  ink += exp(-dh*dh/(lw*lw*2.6))*.4;
  return ink*H.w;
}
// heart: implicit curve, flame licks from noise, core hotter than the rim
vec3 heart(vec2 uv, vec4 H, float solid){   // solid 0: afterglow, outline and halo only
  if (H.w <= .001) return vec3(0.);
  float asp = uRes.x/uRes.y; vec2 p = (uv-H.xy)*vec2(asp,1.)/max(H.z,1e-3);
  float fl = fbm(vec3(p*3.2, uTime*1.6))*.5+.5;
  p.y -= .12; p.x *= 1.1; p += vec2(0., fl*.05*H.w);
  float x = p.x, y = p.y*1.15 + .15, d = pow(x*x + y*y - .3, 3.) - x*x*y*y*y;
  float inside = smoothstep(.002, -.006, d), rim = exp(-abs(d)*260.)*(.7+.3*fl);
  float lick = smoothstep(.0, .5, fl) * smoothstep(.06, -.02, d) * (1. - smoothstep(-.3, .35, -p.y));
  float flick = .85 + .15*sin(uTime*9. + fl*6.);
  float ph = fract(uTime*uHeartBpm/60.), beat = exp(-ph*9.) + .6*exp(-max(ph-.24,0.)*11.)*step(.24,ph);
  float halo = exp(-max(d,0.)*9.) * (1.-inside) * (.35 + .5*beat);
  float depth = smoothstep(0., -.022, d);   // 0 at the outline, 1 deep inside: the core glows from the middle out
  vec3 col = uHeartFlame*(inside*mix(.18, .8+.4*fl, solid) + rim*1.4 + lick*.6*solid + halo*1.2) + uHeartCore*depth*depth*(.45+.55*beat)*(.7+.4*fl)*solid;
  return col * H.w * flick * (1.+.3*beat);
}
void main(){
  vec2 uv = vUv;
  vec2 ab = (uv-.5) * (uKick * .007 + uChroma);
  vec3 c = vec3(texture(uState, uv+ab).r, texture(uState, uv).g, texture(uState, uv-ab).b);
  float sed = texture(uState, uv).a;
  vec3 bl = textureLod(uState, uv, 1.5).rgb*.6 + textureLod(uState, uv, 3.).rgb*.4;
  c = pow(max(c, 0.), vec3(1.3));
  c += bl * uBloom * (.5 + uBands.x*.8);
  // sediment: faint etched memory of everything drawn this session
  float fib = fbm(vec3(uv*vec2(uRes.x/uRes.y,1.)*38., 1.7))*.5+.5;
  c += uA * sed * .05 * smoothstep(.45, .8, fib);
  // ghost: camera luma inside the silhouette, posterised like an etching
  if (uGhost > 0. && uHasVideo > .5) {
    vec2 cu = camUV(uv);
    if (cu.x>0. && cu.x<1. && cu.y>0. && cu.y<1.) {
      float l = dot(texture(uVideo, cu).rgb, vec3(.299,.587,.114));
      float mk = texture(uMask, cu).r * uBody;
      l = floor(l*4.)/4.;
      c += mix(uA, uC, l) * l * mk * uGhost * .9;
    }
  }
  // rings: drawn as thin lines each frame, never written into the field
  float asp = uRes.x/uRes.y; vec2 p = vec2(uv.x*asp, uv.y);
  for (int i=0;i<4;i++){ vec4 r = uRing[i]; if (r.w <= 0.) continue;
    float dd = length(p - vec2(r.x*asp, r.y)) - r.z;
    c += mix(uB, uA, .35) * exp(-dd*dd*60000./(uLine*uLine)) * r.w * .55; }
  // trace: the last silhouette of someone who stayed long and left, cooling slowly
  // the outline is the snapshot of the body as it left, sampled on a soft ring so it reads as a line
  if (uTrace > 0.) { vec2 cu = camUV(uv);
    if (cu.x>0. && cu.x<1. && cu.y>0. && cu.y<1.) { float m = texture(uTraceMask, cu).r, ring8 = 0.;
      vec2 o = vec2(.009, .009*uRes.x/uRes.y) * uLine;
      for (int i=0;i<8;i++){ float a = float(i)*.785398; ring8 += texture(uTraceMask, cu + o*vec2(cos(a), sin(a))).r; }
      float e = abs(m - ring8/8.);
      c += mix(uC, uB, 1.-uTrace) * (smoothstep(.04, .5, e)*1.8 + m*.12) * uTrace; } }
  { float asp = uRes.x/uRes.y; vec2 p = vec2(vUv.x*asp, vUv.y);
    c += mix(uA, uC, .45) * (face(p, 0, asp) + face(p, 1, asp)) + mix(uC, uB, 1.-uTrace) * face(p, 2, asp); }
  vec3 hrt = heart(vUv, uHeart, 1.) + heart(vUv, uHeartTrail[0], 0.) + heart(vUv, uHeartTrail[1], 0.);
  { float asp = uRes.x/uRes.y; vec2 p = vec2(vUv.x*asp, vUv.y); float wl = 1./(uLine*uLine);
    // sparks: soft streaks along their flight, a capsule from the head back along the tail
    for (int i=0;i<16;i++){ vec4 k = uSpark[i]; if (k.w <= 0.) continue;
      vec2 a = vec2(k.x*asp, k.y), t = vec2(uSparkT[i].x*asp, uSparkT[i].y);
      float hh = clamp(dot(p-a, t)/max(dot(t,t), 1e-6), 0., 1.); vec2 d = p - (a + t*hh);
      c += mix(uC, uHeartCore, .5) * exp(-dot(d,d)*90000.*wl) * k.w * (2.2 - 1.4*hh); }
    // thread: a hanging curve between two chests, trembling with the low mids
    if (uThreadAmt > .001 && distance(uThread.xy, uThread.zw) > .01) { vec2 a = vec2(uThread.x*asp, uThread.y), b = vec2(uThread.z*asp, uThread.w);
      vec2 m = (a+b)*.5 - vec2(0., uThreadSag*distance(a,b)); vec2 n = normalize(vec2(a.y-b.y, b.x-a.x));
      float dd = 1e3, hb = 0., amp = uThreadWobble*.16 + uBands.y*uThreadWobble; vec2 prev = a;
      for (int i=1;i<=24;i++){ float h = float(i)/24.;
        vec2 q = mix(mix(a, m, h), mix(m, b, h), h) + n*sin(h*3.14159)*sin(h*18. - uTime*14.)*amp;
        vec2 s = q-prev; float g = clamp(dot(p-prev, s)/max(dot(s,s),1e-7), 0., 1.); float e = length(p - prev - s*g);
        if (e < dd) { dd = e; hb = h; } prev = q; }
      c += mix(uA, uC, hb) * exp(-dd*dd*120000.*wl) * uThreadAmt * 1.4; } }
  vec3 col = uBg + (1. - exp(-c*uExposure));
  col = col*(1. - min(dot(hrt, vec3(.33)), 1.)*.55) + (1. - exp(-hrt*1.8));   // heart burns over the field
  float gr = hash12(gl_FragCoord.xy + fract(uTime*7.)*997.) - .5;
  col += gr * (uGrain + uBands.w*.06);
  vec2 q = uv-.5; col *= 1. - dot(q,q)*.55;
  o = vec4(clamp(col, 0., 1.), 1.);
}`;

function shader(type, src) {
  const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}
function program(fs) {
  const p = gl.createProgram();
  gl.attachShader(p, shader(gl.VERTEX_SHADER, VERT)); gl.attachShader(p, shader(gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'aPos'); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name; u[name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, name); }
  return { p, u };
}
const sim = program(SIM), show = program(SHOW);
const quad = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, quad);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

function tex(filter = gl.LINEAR) {
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}
const maskTex = [tex(), tex()];
let maskSize = [CONFIG.tracking.frameWidth, CONFIG.tracking.frameHeight], maskFront = 0;
gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
for (const t of maskTex) { gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([0])); }
const echoTex = tex(), traceTex = tex();
let lastBodyMask = null;
gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([0]));
gl.bindTexture(gl.TEXTURE_2D, traceTex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([0]));
let echoShown = null;
const videoTex = tex();
gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));

let fbo = [], simW = 0, simH = 0, ping = 0;
function resize() {
  const Q = pick(CONFIG.quality, state.quality);
  const dpr = DEMO ? R.demoDpr : Math.max(Q.ss, Math.min(devicePixelRatio || 1, Q.dpr));
  const w = Math.round(innerWidth * dpr), h = Math.round(innerHeight * dpr);
  const k = DEMO ? R.simScale : Q.field ? Math.min(1, Q.field / h) : 1;
  const sw = Math.max(64, Math.round(w * k)), sh = Math.max(64, Math.round(h * k));
  if (canvas.width === w && canvas.height === h && simW === sw && simH === sh && fbo.length) return;
  canvas.width = w; canvas.height = h; simW = sw; simH = sh;
  for (const f of fbo) { gl.deleteFramebuffer(f.fb); gl.deleteTexture(f.t); }
  fbo = [0, 1].map(() => {
    const t = tex(gl.LINEAR_MIPMAP_LINEAR);
    if (halfFloat) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, simW, simH, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, simW, simH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.generateMipmap(gl.TEXTURE_2D);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    return { t, fb };
  });
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}
addEventListener('resize', resize); resize();

// ───────────────────────── tracking
function createTracker() {
  let worker = null, stream = null, ready = false, busy = false, last = 0, generation = 0;
  const s = { active: false, loading: false, error: '', label: '', settings: null, poses: [], mask: null, maskNew: false, lastSeen: -1e9, devices: [], deviceId: localStorage.getItem('mythtrace.wall.camera') || '' };
  function stop() {
    generation++; stream?.getTracks().forEach(t => t.stop()); stream = null; video.srcObject = null;
    worker?.terminate(); worker = null; ready = false; busy = false;
    Object.assign(s, { active: false, loading: false, poses: [], mask: null, maskNew: false, label: '', settings: null });
  }
  async function start(deviceId = s.deviceId) {
    stop(); const token = generation; s.loading = true; s.error = '';
    try {
      const [cw, ch] = pick(CONFIG.camera.resolutions, state.cam.res), fps = pick(CONFIG.camera.rates, state.cam.fps);
      const want = { width: { ideal: cw }, height: { ideal: ch }, frameRate: { ideal: fps, max: fps } };   // max lets the browser drop frames down to the chosen rate
      if (deviceId) want.deviceId = { exact: deviceId };
      const next = await navigator.mediaDevices.getUserMedia({ video: want, audio: false })
        .catch(() => navigator.mediaDevices.getUserMedia({ video: { width: want.width, height: want.height }, audio: false }));
      if (token !== generation) { next.getTracks().forEach(t => t.stop()); return; }
      stream = next; video.srcObject = stream; await video.play();
      const track = stream.getVideoTracks()[0];
      s.label = track.label; s.settings = track.getSettings(); s.deviceId = s.settings.deviceId || '';
      s.devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
      track.onended = () => { stop(); s.error = 'camera disconnected'; };
      s.active = true;
      worker = new Worker('./wall-worker.js');
      worker.onmessage = ({ data: d }) => {
        if (token !== generation) return;
        if (d.type === 'ready') { ready = true; s.loading = false; }
        if (d.type === 'fatal') { s.error = `model: ${d.error}`; s.loading = false; }
        if (d.type === 'frame') {
          busy = false;
          if (d.error) s.error = d.error;
          if (d.poses?.length) { s.poses = d.poses; s.lastSeen = performance.now(); }
          if (d.mask) { s.mask = d.mask; s.maskNew = true; }
        }
      };
      worker.onerror = e => { s.error = e.message; s.loading = false; busy = false; };
      worker.postMessage({ type: 'init', config: JSON.parse(JSON.stringify(CONFIG)) });
    } catch (e) { if (token === generation) { stop(); s.error = `${e.name}: ${e.message}`; } }
  }
  async function cycle() {
    if (!s.devices.length) s.devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
    if (!s.devices.length) return;
    const i = s.devices.findIndex(d => d.deviceId === s.deviceId);
    const next = s.devices[(i + 1) % s.devices.length];
    localStorage.setItem('mythtrace.wall.camera', next.deviceId);
    await start(next.deviceId);
  }
  function sample(now) {
    if (now - s.lastSeen > CONFIG.tracking.holdMs) s.poses = [];
    if (!ready || busy || !s.active || video.readyState < 2 || now - last < CONFIG.tracking.intervalMs) return;
    busy = true; last = now; const token = generation;
    createImageBitmap(video, { resizeWidth: CONFIG.tracking.frameWidth, resizeHeight: CONFIG.tracking.frameHeight, resizeQuality: 'low' })
      .then(bitmap => { if (token !== generation || !worker) { bitmap.close(); return; } worker.postMessage({ type: 'frame', timestamp: now, bitmap }, [bitmap]); })
      .catch(e => { busy = false; s.error = e.message; });
  }
  // panel: pick a camera by id; restarts only when the camera is running
  async function use(deviceId) {
    s.deviceId = deviceId; localStorage.setItem('mythtrace.wall.camera', deviceId);
    if (s.active || s.loading) await start(deviceId);
  }
  async function list() {
    s.devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
    return s.devices;
  }
  return { state: s, start, stop, sample, cycle, use, list };
}

// ───────────────────────── room sound (analysis only, never routed to speakers)
function createAudio(echo) {
  const A = CONFIG.audio;
  const s = { running: false, suspended: false, error: '', label: '', bands: [0, 0, 0, 0], level: 0, rms: 0, db: -120, gateOpen: false, onset: false,
    devices: [], deviceId: localStorage.getItem('mythtrace.wall.mic') || '' };
  let ctx = null, stream = null, analyser = null, freq = null, time = null, bins = [];
  const peak = [1e-4, 1e-4, 1e-4, 1e-4], floor = [1, 1, 1, 1], norm = [0, 0, 0, 0];
  let flux = 0, fluxAvg = .05, lastOnset = 0, gateBelow = 0, gateK = 0, split = 0;
  // the split moves the edge between the bass band and the voice band
  function layout(sp) {
    split = sp; if (!ctx) return;
    const hz = ctx.sampleRate / A.fftSize, bands = A.bands.map(b => [...b]); bands[0][1] = sp; bands[1][0] = sp;
    bins = bands.map(([lo, hi]) => [Math.max(1, Math.floor(lo / hz)), Math.min(freq.length - 1, Math.max(Math.floor(lo / hz) + 1, Math.ceil(hi / hz)))]);
  }
  async function start(deviceId = s.deviceId) {
    stop(); s.error = '';
    try {
      const want = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
      stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { ...want, deviceId: { exact: deviceId } } : want, video: false })
        .catch(() => navigator.mediaDevices.getUserMedia({ audio: want, video: false }));
      const track = stream.getAudioTracks()[0];
      s.label = track?.label || ''; s.deviceId = track?.getSettings().deviceId || '';
      ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      analyser = ctx.createAnalyser(); analyser.fftSize = A.fftSize; analyser.smoothingTimeConstant = A.analyserSmoothing;
      src.connect(analyser);
      freq = new Float32Array(analyser.frequencyBinCount); time = new Float32Array(analyser.fftSize);
      layout(soundValue('split'));
      peak.fill(1e-4); floor.fill(1);
      if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
      s.running = true;
      await list().catch(() => {});
      await echo.attach(ctx, src);
    } catch (e) { stop(); s.error = `${e.name}: ${e.message}`; }
  }
  function stop() {
    echo.detach();
    stream?.getTracks().forEach(t => t.stop()); stream = null;
    ctx?.close().catch(() => {}); ctx = null; analyser = null;
    Object.assign(s, { running: false, suspended: false, bands: [0, 0, 0, 0], level: 0, rms: 0, db: -120, gateOpen: false, onset: false, label: '' });
    norm.fill(0);
  }
  async function use(deviceId) {
    s.deviceId = deviceId; localStorage.setItem('mythtrace.wall.mic', deviceId);
    if (s.running) await start(deviceId);
  }
  async function list() { s.devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput'); return s.devices; }
  function resume() { if (ctx?.state === 'suspended') ctx.resume().catch(() => {}); }
  function update(now) {
    s.onset = false;
    if (!analyser) return s;
    s.suspended = ctx.state !== 'running';
    if (soundValue('split') !== split) layout(soundValue('split'));
    analyser.getFloatFrequencyData(freq); analyser.getFloatTimeDomainData(time);
    let sum = 0; for (let i = 0; i < time.length; i++) sum += time[i] * time[i];
    s.rms = Math.sqrt(sum / time.length); s.db = 20 * Math.log10(s.rms + 1e-9);
    // noise gate: below the threshold for gateHoldMs the bands fall to zero, so room hum never steers the field
    if (s.db >= soundValue('gateDb')) { s.gateOpen = true; gateBelow = 0; }
    else { if (!gateBelow) gateBelow = now; if (now - gateBelow > A.gateHoldMs) s.gateOpen = false; }
    gateK += ((s.gateOpen ? 1 : 0) - gateK) * (s.gateOpen ? .5 : .08);
    const gain = soundValue('gain');
    let f = 0;
    bins.forEach(([lo, hi], b) => {
      let e = 0; for (let i = lo; i <= hi; i++) { const m = Math.pow(10, freq[i] / 20); e += m * m; }
      e = Math.sqrt(e / (hi - lo + 1));
      peak[b] = Math.max(e, peak[b] * A.peakDecay);
      floor[b] = e < floor[b] ? e : floor[b] + (e - floor[b]) * A.floorRise;
      const v = clamp(Math.pow(clamp((e - floor[b]) / Math.max(peak[b] - floor[b], floor[b] * 2 + 1e-6)), 1.3) * gain) * gateK;
      if (b < 2) f += Math.max(0, v - norm[b]);
      norm[b] = v;
      const k = v > s.bands[b] ? A.attack : A.release;
      s.bands[b] += (v - s.bands[b]) * k;
    });
    s.level = clamp(s.bands[0] * .4 + s.bands[1] * .3 + s.bands[2] * .2 + s.bands[3] * .1);
    flux = f; fluxAvg += (flux - fluxAvg) * .04;
    if (s.gateOpen && flux > fluxAvg * A.onsetRatio && flux > A.onsetMin && now - lastOnset > A.onsetCooldownMs) { s.onset = true; lastOnset = now; }
    return s;
  }
  return { state: s, start, stop, update, resume, use, list };
}

const echo = createEcho(), tracker = createTracker(), audio = createAudio(echo);

// ───────────────────────── body features
const hands = Array.from({ length: 4 }, () => ({ x: .5, y: .5, speed: 0, drift: 0, on: 0 }));   // speed drives the visuals, drift (smoothed) the stillness
function coverScale() {
  const as = canvas.width / canvas.height, av = (video.videoWidth || 16) / (video.videoHeight || 9);
  return as > av ? [1, av / as] : [as / av, 1];
}
function toScreen(lm) {
  const [cx, cy] = coverScale();
  const mx = .5 + (lm.x - .5) / cx, my = .5 + (lm.y - .5) / cy;
  return { x: state.mirror ? 1 - mx : mx, y: 1 - my };
}
let bodyCentre = { x: .5, y: .5 };
function updateBody(now, dt) {
  const poses = tracker.state.poses;
  const present = poses.length > 0 || (tracker.state.mask && now - tracker.state.lastSeen < CONFIG.tracking.holdMs);
  if (present) state.lastBodyAt = now;
  state.body += ((present ? 1 : 0) - state.body) * Math.min(1, dt * 3);
  const idleTarget = now - state.lastBodyAt > R.idleAfterMs ? 1 : 0;
  state.idle += (idleTarget - state.idle) * Math.min(1, dt * 1000 / R.idleFadeMs);
  const a = CONFIG.tracking.handSmoothing;
  for (let i = 0; i < 4; i++) {
    const pose = poses[i >> 1], idx = i % 2 ? 20 : 19, wrist = i % 2 ? 16 : 15;
    const lm = pose && ((pose[idx]?.visibility ?? 1) > .45 ? pose[idx] : (pose[wrist]?.visibility ?? 0) > .45 ? pose[wrist] : null);
    const h = hands[i];
    if (lm) {
      const p = toScreen(lm), sp = Math.hypot(p.x - h.x, p.y - h.y) / Math.max(dt, 1e-3);
      h.speed += (clamp(sp * .6) - h.speed) * .3;
      const ox = h.x, oy = h.y; h.x += (p.x - h.x) * a; h.y += (p.y - h.y) * a; h.on = Math.min(1, h.on + dt * 4);
      h.drift += (Math.hypot(h.x - ox, h.y - oy) / Math.max(dt, 1e-3) - h.drift) * Math.min(1, dt * 4);
    } else { h.on = Math.max(0, h.on - dt * 2); h.speed *= .9; h.drift *= .9; }
  }
  const p0 = poses[0], Bc = BR, vis = i => p0?.[i] ? (p0[i].visibility ?? 1) : 0;
  const hipsSeen = Math.min(vis(23), vis(24)) >= Bc.minVisibility;
  if (p0?.[11] && p0?.[24]) {
    const c = toScreen({ x: (p0[11].x + p0[12].x + p0[23].x + p0[24].x) / 4, y: (p0[11].y + p0[12].y + p0[23].y + p0[24].y) / 4 });
    bodyCentre.x += (c.x - bodyCentre.x) * .2; bodyCentre.y += (c.y - bodyCentre.y) * .2;
    // chest: two thirds up from the hips toward the shoulders
    const sh = toScreen({ x: (p0[11].x + p0[12].x) / 2, y: (p0[11].y + p0[12].y) / 2 });
    // hips hidden (a seated person, a close camera): estimate them below the shoulders from the shoulder width
    const sw = Math.hypot(toScreen(p0[11]).x - toScreen(p0[12]).x, toScreen(p0[11]).y - toScreen(p0[12]).y);
    const hp = hipsSeen ? toScreen({ x: (p0[23].x + p0[24].x) / 2, y: (p0[23].y + p0[24].y) / 2 }) : { x: sh.x, y: sh.y - sw * Bc.hiddenHipDrop };
    const t = state.torso, cx = hp.x + (sh.x - hp.x) * .66, cy = hp.y + (sh.y - hp.y) * .66;
    // speed of the smoothed chest: landmark jitter on a still body stays below the stillness threshold
    const ox = t.x, oy = t.y;
    t.x += (cx - t.x) * Math.min(1, dt * 6); t.y += (cy - t.y) * Math.min(1, dt * 6);
    t.speed += (Math.hypot(t.x - ox, t.y - oy) / Math.max(dt, 1e-3) - t.speed) * Math.min(1, dt * 4);
    t.h += (Math.hypot(sh.x - hp.x, sh.y - hp.y) - t.h) * Math.min(1, dt * 3);
  }
  const p1 = poses[1];
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }), chest = (s1, h1) => ({ x: h1.x + (s1.x - h1.x) * .66, y: h1.y + (s1.y - h1.y) * .66 });
  state.chest2 = p1?.[11] && p1?.[24] ? toScreen(chest(mid(p1[11], p1[12]), mid(p1[23], p1[24]))) : null;
  updateFaces(poses, dt);
  if (state.confident && state.faces[0].amt > .8) state.lastFace = JSON.parse(JSON.stringify(state.faces[0]));
  // confidence with hysteresis: a single dropped or phantom pose frame never flips the branches
  const raw = Math.min(vis(0), vis(11), vis(12)) >= Bc.minVisibility;   // head and shoulders are enough, hips are optional
  if (raw) { state.missSince = -1e9; if (state.seenSince < 0) state.seenSince = now; if (now - state.seenSince >= Bc.confirmMs) state.confident = true; }
  else { state.seenSince = -1e9; if (state.missSince < 0) state.missSince = now; if (now - state.missSince >= Bc.loseMs) state.confident = false; }
  updateBranches(now, dt, state.confident);
}

// Face from the pose itself (points 0–10): no second model, the same 15 Hz as the body.
function updateFaces(poses, dt) {
  const F = CONFIG.face, asp = canvas.width / canvas.height, k = Math.min(1, dt * F.smoothPerSec);
  state.faces.forEach((f, i) => {
    const p = poses[i], vis = n => p?.[n] ? (p[n].visibility ?? 1) : 0;
    // body axis: shoulders → nose. A head below the shoulders on screen means a confused pose: the face fades out.
    const sh = p && p[11] && p[12] && p[0] ? toScreen({ x: (p[11].x + p[12].x) / 2, y: (p[11].y + p[12].y) / 2 }) : null, nose = sh ? toScreen(p[0]) : null;
    const ax = sh ? { x: (nose.x - sh.x) * asp, y: nose.y - sh.y } : null, al = ax ? Math.hypot(ax.x, ax.y) || 1 : 1;
    const upright = ax && ax.y / al > F.upright;
    const ok = p && upright && Math.min(vis(2), vis(5)) >= F.minVisibility;
    f.amt += ((ok ? 1 : 0) - f.amt) * Math.min(1, dt * 4);
    if (!ok) return;
    const S = n => toScreen(p[n]), go = (o, t) => { o.x += (t.x - o.x) * k; o.y += (t.y - o.y) * k; };
    const eL = S(2), eR = S(5), up = { x: ax.x / al, y: ax.y / al };
    // mouth must sit below the eye line along the body axis, otherwise it comes from the eyes
    const below = q => ((q.x - (eL.x + eR.x) / 2) * asp * up.x + (q.y - (eL.y + eR.y) / 2) * up.y) < 0;
    const mouth = Math.min(vis(9), vis(10)) >= F.minVisibility && below(S(9)) && below(S(10));
    go(f.eL, eL); go(f.eR, eR);
    const me = { x: (eL.x + eR.x) / 2, y: (eL.y + eR.y) / 2 }, ed = Math.hypot((eR.x - eL.x) * asp, eR.y - eL.y);
    const md = { x: me.x - up.x * ed * .9 / asp, y: me.y - up.y * ed * .9 };   // fallback mouth: below the eyes along the body axis
    const mL = mouth ? S(9) : { x: md.x - (eR.x - eL.x) * .4, y: md.y - (eR.y - eL.y) * .4 }, mR = mouth ? S(10) : { x: md.x + (eR.x - eL.x) * .4, y: md.y + (eR.y - eL.y) * .4 };
    go(f.mL, mL); go(f.mR, mR);
    const ears = Math.min(vis(7), vis(8)) >= F.minVisibility;
    const r = ears ? Math.hypot((S(7).x - S(8).x) * asp, S(7).y - S(8).y) * F.head : ed * 1.5;
    const hc = ears ? { x: (S(7).x + S(8).x) / 2, y: (S(7).y + S(8).y) / 2 + r * .18 } : { x: me.x, y: me.y + r * .1 };
    go(f.head, hc); f.head.r += (r - f.head.r) * k;
  });
}

// Score branches: what the wall does with presence, a pause and a departure.
function updateBranches(now, dt, confident) {
  const Bc = BR, on = k => state.branches && Bc[k].on && !state.branchOff.has(k), t = state.torso;
  const trailK = pick(CONFIG.effects.trail, state.trail).k;
  if (confident) {
    if (state.presentSince < 0) {
      // Встреча: someone arrives after a long empty room
      if (on('meet') && now - state.absentSince > Bc.meet.absentMs)
        for (let i = 0; i < Bc.meet.rings; i++) state.meetQueue.push(now + i * Bc.meet.ringGapMs);
      state.presentSince = now;
    }
  } else if (state.presentSince >= 0) {
    // След: a long presence leaves its last silhouette glowing
    if (on('trace') && now - state.presentSince > Bc.trace.presentMs) { state.traceUntil = now + Bc.trace.holdMs * (1 + trailK * Bc.trace.trailHold); state.traceSnap = true; state.traceFace = state.lastFace; }
    state.presentSince = -1e9; state.absentSince = now;
  }
  const hand = Math.max(...hands.map(h => h.on > .5 ? h.drift : 0));
  const still = confident && t.speed < Bc.stillSpeed && hand < Bc.handStill;
  if (still) { if (state.stillSince < 0) state.stillSince = now; } else state.stillSince = -1e9;
  const presentFor = state.presentSince >= 0 ? now - state.presentSince : 0, stillFor = state.stillSince >= 0 ? now - state.stillSince : 0;
  // Сердце: confident for a while, then standing still – a red flame grows inside the chest
  const H = Bc.heart;
  if (on('heart') && presentFor > H.confidentMs && stillFor > H.stillMs) state.heart = Math.min(1, state.heart + H.growPerSec * dt);
  else state.heart = Math.max(0, state.heart - (confident ? H.fallPerSec : H.lostPerSec) * dt);
  // afterglow: two lagging hearts follow the chest, so a moving heart leaves a soft smear
  state.heartTrail.forEach((p, i) => { const r = Math.min(1, dt * H.trailFollow[i]); p.x += (t.x - p.x) * r; p.y += (t.y - p.y) * r; });
  // Покой: a long stillness slows the field and lets the outline thicken
  const C = Bc.calm, calmTarget = on('calm') && stillFor > C.stillMs ? 1 : 0;
  state.calm += (calmTarget - state.calm) * Math.min(1, dt * C.easePerSec * 4);
  state.trace = on('trace') && now < state.traceUntil ? Math.min(1, (state.traceUntil - now) / (Bc.trace.holdMs * (1 + trailK * Bc.trace.trailHold)) * 1.6) : 0;
  // Искры: a sharp hand gesture throws sparks along its direction
  const S = Bc.sparks;
  for (const h of hands) {
    const vx = (h.x - (h.px ?? h.x)) / Math.max(dt, 1e-3), vy = (h.y - (h.py ?? h.y)) / Math.max(dt, 1e-3); h.px = h.x; h.py = h.y;
    if (on('sparks') && confident && h.on >= S.handSettled && Math.hypot(vx, vy) > S.handSpeed && now - state.sparkAt > S.cooldownMs) {
      state.sparkAt = now; const n = Math.hypot(vx, vy);
      for (let i = 0; i < S.perBurst; i++) { const a = Math.atan2(vy, vx) + (Math.random() - .5) * .9, v = S.speed * (.6 + Math.random() * .8);
        state.sparks.push({ x: h.x, y: h.y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: S.lifeSec * (.6 + Math.random() * .6), age: 0 }); }
      while (state.sparks.length > S.max) state.sparks.shift();
    }
  }
  for (const k of state.sparks) { k.age += dt; k.x += k.vx * dt; k.y += k.vy * dt; const f = Math.exp(-S.drag * dt); k.vx *= f; k.vy *= f; }
  state.sparks = state.sparks.filter(k => k.age < k.life);
  // Нить: two people confidently in frame, a glowing thread between their chests, snapping when they part
  const Th = Bc.thread, c2 = state.chest2, dist = c2 ? Math.hypot(c2.x - t.x, c2.y - t.y) : 9;
  const thTarget = on('thread') && confident && c2 && dist < Th.breakDist ? 1 : 0;
  state.thread += (thTarget - state.thread) * Math.min(1, dt * (thTarget ? Th.easePerSec : Th.easePerSec * 4 / (1 + trailK * 2)));
  // Голос: a loud phrase triggers the echo at once
  const Vc = Bc.voice, lvl = audio.state.running ? audio.state.level : 0;
  // a phrase starts when sound rises after quietMs of quiet; it fires once if it lasts holdMs and peaks above `level`
  if (lvl < Vc.quiet) { if (now - state.quietAt > 400) { state.quietSince = now; state.phraseAt = -1e9; state.phraseDone = false; } state.quietAt = now; }
  else if (state.phraseAt < 0 && !state.phraseDone && state.quietAt - state.quietSince > Vc.quietMs) { state.phraseAt = now; state.phrasePeak = 0; }
  if (state.phraseAt > 0) state.phrasePeak = Math.max(state.phrasePeak, lvl);
  if (on('voice') && state.phraseAt > 0 && now - state.phraseAt > Vc.holdMs && state.phrasePeak > Vc.level && now - state.voiceAt > Vc.cooldownMs && echo.state.mode !== 'off') {
    state.voiceAt = now; state.phraseAt = -1e9; state.phraseDone = true; echo.state.open = true; echo.state.nextAt = now;
  }
  while (state.meetQueue.length && now >= state.meetQueue[0]) {
    state.meetQueue.shift();
    state.rings.push({ x: t.x, y: t.y, r: 0, born: now, amp: 1.4 }); if (state.rings.length > R.rings) state.rings.shift(); state.kick = Math.max(state.kick, Bc.meet.kick);
  }
}

// ───────────────────────── palette
function paletteMix(now) {
  const P = CONFIG.palettes, k = clamp((now - state.paletteAt) / CONFIG.paletteFadeMs);
  const e = k * k * (3 - 2 * k), from = P[state.paletteFrom], to = P[state.palette];
  const mix = key => { const a = hex(from[key]), b = hex(to[key]); return a.map((v, i) => v + (b[i] - v) * e); };
  return { bg: mix('bg'), a: mix('a'), b: mix('b'), c: mix('c') };
}
function setPalette(i, now = performance.now()) {
  if (i === state.palette) return;
  state.paletteFrom = state.palette; state.palette = i; state.paletteAt = now;
  document.documentElement.style.setProperty('--bg', CONFIG.palettes[i].bg);
}

function setScene(i, now = performance.now()) {
  const sc = CONFIG.scenes[i]; if (!sc) return;
  state.scene = i; state.sceneAt = now;
  for (const k of LOOK_KEYS) if (k in sc) target[k] = sceneValue(i, k);
  state.memory = sceneValue(i, 'memory'); state.ghost = sceneValue(i, 'ghost');
  setPalette(sc.palette, now);
  if (state.demo) echo.setMode('off', now);
  else if (typeof sc.echo === 'number') { echo.setMode('on', now); echo.state.degree = sc.echo; }
  else echo.setMode(sc.echo, now);
  if (!state.demo) localStorage.setItem('mythtrace.wall.scene', String(i));
  panel?.rebuild();
  const card = $('card'); card.textContent = sc.name; card.classList.remove('show'); void card.offsetWidth; card.classList.add('show');
  hud();
}

// ───────────────────────── own versions on top of the templates
let panel = null;
const sceneName = i => CONFIG.scenes[i]?.name;
const near = (a, b) => Math.abs(a - b) < 1e-9;
function sceneValue(i, k) { const own = tune.live.scenes[sceneName(i)]; return own && k in own ? own[k] : CONFIG.scenes[i][k]; }
function setSceneTune(k, v) {
  const i = Math.max(0, state.scene), n = sceneName(i), own = tune.live.scenes[n] ||= {};
  if (near(v, CONFIG.scenes[i][k])) delete own[k]; else own[k] = v;
  if (!Object.keys(own).length) delete tune.live.scenes[n];
  if (k === 'memory') state.memory = v; else if (k === 'ghost') state.ghost = v; else target[k] = v;
}
// sound: a preset is the template, sensitivity, gate and split can be moved on top of it
const soundProfile = () => pick(CONFIG.audio.profiles, tune.live.audio.profile ?? CONFIG.audio.defaultProfile);
function soundValue(k) { return k in tune.live.audio ? tune.live.audio[k] : soundProfile()[k]; }
function setSoundTune(k, v) {
  if (k === 'profile') { tune.live.audio = v === CONFIG.audio.defaultProfile ? {} : { profile: v }; return; }
  if (near(v, soundProfile()[k])) delete tune.live.audio[k]; else tune.live.audio[k] = v;
}
const tuneEmpty = t => !Object.keys(t.scenes).length && !Object.keys(t.branches).length && !Object.keys(t.audio).length;
function setBranchTune(k, v) {
  if (near(v, pathGet(CONFIG.branches, k))) delete tune.live.branches[k]; else tune.live.branches[k] = v;
  pathSet(BR, k, v);
}
const canon = o => JSON.stringify(o, (k, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v);
const tuneDirty = () => canon(tune.live) !== canon(tune.saved);
const sceneOwn = i => !!tune.live.scenes[sceneName(i)];
function setCam(key, v) {
  state.cam[key] = v; localStorage.setItem(key === 'res' ? 'mythtrace.wall.camres' : 'mythtrace.wall.camfps', String(v));
  if (tracker.state.active) tracker.start();
}
function setMirror(v) { state.mirror = v; localStorage.setItem('mythtrace.wall.mirror', v ? '1' : '0'); }
const tuneActions = {
  save() {
    tune.saved = JSON.parse(JSON.stringify(tune.live));
    if (!tuneEmpty(tune.saved)) localStorage.setItem(TUNE_KEY, JSON.stringify(tune.saved));
    else localStorage.removeItem(TUNE_KEY);
    hud(); return 'own version saved';
  },
  reset(sec) {
    if (sec === 0) { setCam('res', CONFIG.camera.defaultResolution); setCam('fps', CONFIG.camera.defaultRate); setMirror(true); return 'camera defaults'; }
    if (sec === 1) { const pr = tune.live.audio.profile; tune.live.audio = pr ? { profile: pr } : {}; return `sound back to ${soundProfile().name} · S to save`; }
    if (sec === 3) { for (const k of Object.keys(tune.live.branches)) pathSet(BR, k, pathGet(CONFIG.branches, k)); tune.live.branches = {}; return 'branch thresholds back to template · S to save'; }
    const i = Math.max(0, state.scene); delete tune.live.scenes[sceneName(i)];
    for (const p of CONFIG.panel.scene) setSceneTune(p.key, CONFIG.scenes[i][p.key]);
    hud(); return `${sceneName(i)} back to template · S to save`;
  },
  link() {
    const parts = [`scene=${Math.max(0, state.scene)}`], own = tune.live.scenes[sceneName(Math.max(0, state.scene))];
    const pairs = o => Object.entries(o).map(([k, v]) => `${k}:${+(+v).toPrecision(6)}`).join(',');
    if (own) parts.push(`tune=${pairs(own)}`);
    if (Object.keys(tune.live.branches).length) parts.push(`btune=${pairs(tune.live.branches)}`);
    const { profile, ...au } = tune.live.audio;
    if (profile) parts.push(`sound=${profile}`);
    if (Object.keys(au).length) parts.push(`atune=${pairs(au)}`);
    if (!state.mirror) parts.push('mirror=0');
    if (state.cam.res !== CONFIG.camera.defaultResolution) parts.push(`res=${pick(CONFIG.camera.resolutions, state.cam.res).join('x')}`);
    if (state.cam.fps !== CONFIG.camera.defaultRate) parts.push(`fps=${pick(CONFIG.camera.rates, state.cam.fps)}`);
    return `${location.origin}${location.pathname}?${parts.join('&')}`;
  },
  status() {
    if (tuneDirty()) return 'unsaved changes · S to save';
    return tuneEmpty(tune.saved) ? 'all templates' : 'own version saved';
  },
};
function panelSections() {
  const i = Math.max(0, state.scene), sc = CONFIG.scenes[i], t = tracker.state;
  const look = k => k === 'memory' ? state.memory : k === 'ghost' ? state.ghost : target[k];
  return [
    { title: 'camera', info: () => { const st = tracker.state.settings; return st ? `${st.width}×${st.height} · ${Math.round(st.frameRate || 0)} fps` : tracker.state.active ? 'starting' : 'off · C to start'; }, rows: [
      { name: 'device', kind: 'select', options: () => t.devices.map((d, n) => ({ value: d.deviceId, label: short(d.label) || `camera ${n + 1}` })), get: () => t.deviceId, set: v => tracker.use(v) },
      { name: 'resolution', kind: 'select', options: () => CONFIG.camera.resolutions.map((r, n) => ({ value: n, label: r.join('×') })), get: () => state.cam.res, set: v => setCam('res', +v), template: () => CONFIG.camera.defaultResolution, reset: () => setCam('res', CONFIG.camera.defaultResolution) },
      { name: 'frame rate', kind: 'select', options: () => CONFIG.camera.rates.map((r, n) => ({ value: n, label: `${r} fps` })), get: () => state.cam.fps, set: v => setCam('fps', +v), template: () => CONFIG.camera.defaultRate, reset: () => setCam('fps', CONFIG.camera.defaultRate) },
      { name: 'mirror', kind: 'toggle', get: () => state.mirror, set: v => setMirror(v), template: () => true, reset: () => setMirror(true) },
    ] },
    { title: 'sound', info: () => { const a = audio.state; return a.running ? `${Math.round(a.db)} dB · gate ${a.gateOpen ? 'open' : 'closed'}` : 'off · A to start'; }, rows: [
      { name: 'microphone', kind: 'select', options: () => audio.state.devices.map((d, n) => ({ value: d.deviceId, label: short(d.label) || `microphone ${n + 1}` })), get: () => audio.state.deviceId, set: v => audio.use(v) },
      { name: 'preset', kind: 'select', options: () => CONFIG.audio.profiles.map((pr, n) => ({ value: n, label: pr.name })), get: () => tune.live.audio.profile ?? CONFIG.audio.defaultProfile, set: v => setSoundTune('profile', +v), template: () => CONFIG.audio.defaultProfile, reset: () => setSoundTune('profile', CONFIG.audio.defaultProfile) },
      { name: 'level', kind: 'meter', get: () => { const [lo, hi] = CONFIG.audio.meterDb, k = db => clamp((db - lo) / (hi - lo)); return { level: audio.state.running ? k(audio.state.db) : 0, mark: k(soundValue('gateDb')), bands: audio.state.bands, open: audio.state.gateOpen }; } },
      ...CONFIG.panel.audio.map(p => ({ ...p, kind: 'range', get: () => soundValue(p.key), template: () => soundProfile()[p.key], set: v => setSoundTune(p.key, v), reset: () => setSoundTune(p.key, soundProfile()[p.key]) })),
    ] },
    { title: `scene ${i + 1} · ${sc.name}`, focus: true, rows: CONFIG.panel.scene.map(p => ({ ...p, kind: 'range', get: () => look(p.key), template: () => sc[p.key], set: v => setSceneTune(p.key, v), reset: () => setSceneTune(p.key, sc[p.key]) })) },
    { title: 'branch thresholds · all scenes', rows: CONFIG.panel.branches.map(p => ({ ...p, kind: 'range', get: () => pathGet(BR, p.key), template: () => pathGet(CONFIG.branches, p.key), set: v => setBranchTune(p.key, v), reset: () => setBranchTune(p.key, pathGet(CONFIG.branches, p.key)) })) },
  ];
}

// Demo pulse for the landing page: a slow breathing groove, no microphone involved.
const demo = { bands: [0, 0, 0, 0], level: 0, onset: false, running: false, nextHit: 0 };
function demoSound(now) {
  const t = now / 1000, breath = .5 + .5 * Math.sin(t * .21);
  demo.onset = false;
  if (now > demo.nextHit) { demo.onset = true; demo.nextHit = now + 1400 + Math.random() * 2600; demo.kick = 1; }
  demo.kick = (demo.kick || 0) * .93;
  demo.bands = [clamp(.25 + .5 * demo.kick + .2 * breath), clamp(.3 + .3 * Math.sin(t * .37) ** 2), clamp(.25 + .45 * breath * Math.sin(t * .13) ** 2), clamp(.15 + .25 * Math.sin(t * 1.7) ** 2)];
  demo.level = clamp(demo.bands[0] * .4 + demo.bands[1] * .3 + demo.bands[2] * .2 + demo.bands[3] * .1);
  return demo;
}

// ───────────────────────── overlaps
// Layers earlier in CONFIG.mix.order duck the later ones by their own presence, eased, so a burning heart
// quiets sparks and echo silhouettes instead of all of them piling up at full strength.
function mixLayers(ev, dt) {
  const M = CONFIG.mix, pres = { heart: state.heart, thread: state.thread, echo: ev ? clamp(ev.amount) : 0,
    sparks: Math.min(1, state.sparks.length / 6), trace: state.trace, rings: Math.min(1, state.rings.reduce((n, r) => n + r.amp, 0) / 2) };
  let top = 0;
  for (const k of M.order) {
    const want = 1 - M.duck * top;
    state.mixK[k] += (want - state.mixK[k]) * Math.min(1, dt * M.easePerSec);
    top = Math.max(top, pres[k]);
  }
}
const edgeFade = (x, y) => clamp(Math.min(x, 1 - x, y, 1 - y) / CONFIG.mix.edge);

// ───────────────────────── loop
const emit = new Float32Array(24), ring = new Float32Array(16);
let lastT = performance.now(), frames = 0, fpsAt = lastT;
function frame(now) {
  requestAnimationFrame(frame);
  if (DEMO && now - lastT < 1000 / R.demoFps - 2) return;
  const dt = Math.min(.05, (now - lastT) / 1000); lastT = now;
  frames++; if (now - fpsAt > 1000) { state.fps = frames * 1000 / (now - fpsAt); frames = 0; fpsAt = now; hud(); }
  tracker.sample(now);
  const snd = state.demo ? demoSound(now) : audio.update(now);
  echo.update(now);
  const ev = echo.visual(now);
  updateBody(now, dt);
  mixLayers(ev, dt);
  if (state.drift && now - state.driftAt > (state.driftMs || CONFIG.chapterMs)) { state.driftAt = now; setScene((Math.max(0, state.scene) + 1) % CONFIG.scenes.length, now); }
  target.memory = state.memory; target.ghost = state.ghost;
  const ease = 1 - Math.exp(-dt * 3000 / CONFIG.sceneFadeMs);
  for (const k of LOOK_KEYS) look[k] += (target[k] - look[k]) * ease;

  if (snd.onset) {
    const src = state.body > .3 ? bodyCentre : { x: .2 + Math.random() * .6, y: .25 + Math.random() * .5 };
    state.rings.push({ x: src.x, y: src.y, r: 0, born: now, amp: .5 + snd.bands[0] * .8 });
    if (state.rings.length > R.rings) state.rings.shift();
    state.kick = Math.min(1.2, state.kick + .6 + snd.bands[0] * .4);
  }
  state.kick *= Math.pow(.02, dt);

  // emitters: 4 hands, pointer, idle wanderers fill free slots
  emit.fill(0); let slot = 0;
  for (const h of hands) if (h.on > .02 && slot < 6) emit.set([h.x, h.y, h.on * (.5 + h.speed * 2), .012 + h.speed * .012], 4 * slot++);
  const pointerOn = clamp(1 - (now - state.pointer.at) / 1500);
  if (pointerOn > 0 && slot < 6) emit.set([state.pointer.x, state.pointer.y, pointerOn * (.5 + state.pointer.speed * 2), .014], 4 * slot++);
  const ts = now / 1000;
  const wander = Math.max(state.idle, look.ambientFloor), wn = look.wanderers;
  for (let k = 0; k < Math.ceil(wn) && slot < 6; k++) {
    const x = .5 + .42 * Math.sin(ts * (.19 + k * .047) + k * 2.1) * Math.cos(ts * .041 + k);
    const y = .5 + .38 * Math.sin(ts * (.13 + k * .039) + k * 1.3);
    emit.set([x, y, wander * clamp(wn - k) * (.6 + snd.level * 1.4), .005 + snd.bands[0] * .005], 4 * slot++);
  }
  ring.fill(0);
  state.rings = state.rings.filter(r => (now - r.born) / 1000 < R.ringLife);
  state.rings.forEach((r, i) => { const age = (now - r.born) / 1000; ring.set([r.x, r.y, age * look.ringSpeed, r.amp * (1 - age / R.ringLife) * state.mixK.rings], 4 * i); });

  // mask upload
  const ms = tracker.state; let fresh = 0;
  if (ms.maskNew && ms.mask) {
    maskFront ^= 1; maskSize = [ms.mask.width, ms.mask.height];
    gl.bindTexture(gl.TEXTURE_2D, maskTex[maskFront]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, ms.mask.width, ms.mask.height, 0, gl.RED, gl.UNSIGNED_BYTE, ms.mask.bytes);
    echo.noteMask(ms.mask);
    ms.maskNew = false; fresh = 1;
    if (state.confident) lastBodyMask = ms.mask;
  }
  if (state.traceSnap && lastBodyMask) {
    gl.bindTexture(gl.TEXTURE_2D, traceTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, lastBodyMask.width, lastBodyMask.height, 0, gl.RED, gl.UNSIGNED_BYTE, lastBodyMask.bytes);
    state.traceSnap = false;
  }
  const hasVideo = ms.active && video.readyState >= 2 && look.ghost > .01;
  if (hasVideo) { gl.bindTexture(gl.TEXTURE_2D, videoTex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video); }

  const pal = paletteMix(now), cover = coverScale();
  const decay = Math.pow(Math.min(.998, look.memory + snd.bands[0] * .004), dt * 60), sedDecay = Math.pow(R.sedimentDecay, dt * 60);
  const body = ms.active ? state.body : 0;

  // sim pass
  const src = fbo[ping], dst = fbo[ping ^ 1];
  gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb); gl.viewport(0, 0, simW, simH);
  gl.useProgram(sim.p); const u = sim.u;
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src.t); gl.uniform1i(u.uPrev, 0);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, maskTex[maskFront]); gl.uniform1i(u.uMask, 1);
  gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, maskTex[maskFront ^ 1]); gl.uniform1i(u.uMaskPrev, 2);
  gl.uniform2f(u.uRes, simW, simH); gl.uniform2f(u.uMaskTexel, 1 / maskSize[0], 1 / maskSize[1]);
  gl.uniform2f(u.uCover, cover[0], cover[1]); gl.uniform1f(u.uMirror, state.mirror ? 1 : 0);
  gl.uniform1f(u.uTime, ts); gl.uniform1f(u.uDt, dt); gl.uniform1f(u.uDecay, decay); gl.uniform1f(u.uSedDecay, sedDecay);
  gl.uniform1f(u.uBody, body); gl.uniform1f(u.uLevel, snd.level); gl.uniform1f(u.uKick, state.kick); gl.uniform1f(u.uFresh, fresh);
  gl.uniform4f(u.uBands, ...snd.bands);
  gl.uniform3f(u.uA, ...pal.a); gl.uniform3f(u.uB, ...pal.b); gl.uniform3f(u.uC, ...pal.c);
  gl.uniform4fv(u.uEmit, emit);
  const calmK = 1 - state.calm * (1 - BR.calm.flowMul);
  gl.uniform1f(u.uFlow, look.flow * calmK); gl.uniform1f(u.uBassFlow, look.bassFlow * calmK); gl.uniform1f(u.uPush, R.bodyPush);
  if (ev && ev.mask !== echoShown) {
    echoShown = ev.mask; gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, echoTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, ev.mask.w, ev.mask.h, 0, gl.RED, gl.UNSIGNED_BYTE, ev.mask.bytes);
  }
  gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, echoTex); gl.uniform1i(u.uEchoMask, 3);
  gl.uniform1f(u.uEchoAmt, ev ? ev.amount * CONFIG.echo.ink / .35 * state.mixK.echo : 0);
  gl.uniform2f(u.uEchoShift, ev ? ev.shift[0] : 0, ev ? ev.shift[1] : 0); gl.uniform1f(u.uEchoScale, ev ? ev.scale : 1);
  gl.uniform1f(u.uSwirl, R.handSwirl); gl.uniform1f(u.uEdgeInk, look.edgeInk * (1 + state.calm * (BR.calm.inkMul - 1))); gl.uniform1f(u.uMotionInk, look.motionInk); gl.uniform1f(u.uVoid, R.bodyVoid);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.bindTexture(gl.TEXTURE_2D, dst.t); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, dst.t); gl.generateMipmap(gl.TEXTURE_2D);
  ping ^= 1;

  // display pass
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height);
  gl.useProgram(show.p); const v = show.u;
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, dst.t); gl.uniform1i(v.uState, 0);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, maskTex[maskFront]); gl.uniform1i(v.uMask, 1);
  gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, videoTex); gl.uniform1i(v.uVideo, 2);
  gl.uniform2f(v.uRes, canvas.width, canvas.height); gl.uniform2f(v.uCover, cover[0], cover[1]); gl.uniform1f(v.uMirror, state.mirror ? 1 : 0);
  gl.uniform1f(v.uTime, ts); gl.uniform1f(v.uKick, state.kick); gl.uniform1f(v.uExposure, look.exposure);
  gl.uniform1f(v.uBloom, look.bloom); gl.uniform1f(v.uGrain, look.grain); gl.uniform1f(v.uGhost, look.ghost);
  gl.uniform1f(v.uBody, body); gl.uniform1f(v.uHasVideo, hasVideo ? 1 : 0);
  gl.uniform4f(v.uBands, ...snd.bands);
  gl.uniform3f(v.uBg, ...pal.bg); gl.uniform3f(v.uA, ...pal.a); gl.uniform3f(v.uB, ...pal.b); gl.uniform3f(v.uC, ...pal.c); gl.uniform4fv(v.uRing, ring);
  const FX = CONFIG.effects, ch = pick(FX.chroma, state.chroma), H = BR.heart, T = state.torso;
  gl.uniform1f(v.uChroma, ch.base + ch.bass * snd.bands[0]);
  const hs = T.h * H.size * (.55 + .45 * state.heart), trailK = pick(FX.trail, state.trail).k, Bc = BR;
  gl.uniform4f(v.uHeart, T.x, T.y, hs, state.heart);
  gl.uniform4fv(v.uHeartTrail, state.heartTrail.flatMap((p, i) => { const off = Math.hypot(p.x - T.x, p.y - T.y) > .01; return [p.x, p.y, hs * (1 + .12 * (i + 1)), off ? state.heart * H.trailAmt[i] * Math.min(1, trailK) : 0]; }));
  gl.uniform1f(v.uLine, pick(FX.line, state.line).w); gl.uniform1f(v.uThreadSag, Bc.thread.sag); gl.uniform1f(v.uThreadWobble, Bc.thread.wobble);
  gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, traceTex); gl.uniform1i(v.uTraceMask, 3);
  gl.uniform3f(v.uHeartCore, ...hex(H.core)); gl.uniform1f(v.uHeartBpm, H.bpm); gl.uniform3f(v.uHeartFlame, ...hex(H.flame)); gl.uniform1f(v.uTrace, state.trace * state.mixK.trace);
  const sp = new Float32Array(64), st = new Float32Array(64), tail = -Bc.sparks.streakSec * trailK;
  state.sparks.forEach((k, i) => { if (i < 16) { sp.set([k.x, k.y, 0, (1 - k.age / k.life) * state.mixK.sparks * edgeFade(k.x, k.y)], i * 4); st.set([k.vx * tail, k.vy * tail, 0, 0], i * 4); } });
  gl.uniform4fv(v.uSpark, sp); gl.uniform4fv(v.uSparkT, st); const c2 = state.chest2 || T;
  gl.uniform4f(v.uThread, T.x, T.y, c2.x, c2.y); gl.uniform1f(v.uThreadAmt, state.thread * state.mixK.thread);
  // faces: two live, the third is the trace face cooling with the trace
  const Fc = CONFIG.face, fu = new Float32Array(36), voice = audio.state.running ? clamp(snd.bands[1] * .7 + snd.bands[2] * .7) : 0;
  const putFace = (f, slot, amt) => { if (!f) return; fu.set([f.eL.x, f.eL.y, f.eR.x, f.eR.y, f.mL.x, f.mL.y, f.mR.x, f.mR.y, f.head.x, f.head.y, f.head.r, amt], slot * 12); };
  state.faces.forEach((f, i) => putFace(f, i, f.amt * Fc.amount * (ms.active ? state.body : 0)));
  putFace(state.traceFace, 2, state.trace * state.mixK.trace * Fc.amount);
  gl.uniform4fv(v.uFace, fu); gl.uniform3f(v.uFaceOpen, voice * Fc.mouthOpen, (state.faces[1].amt > .5 ? voice : 0) * Fc.mouthOpen, 0); gl.uniform1f(v.uFaceEye, Fc.eye);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  meter(snd);
}

// ───────────────────────── HUD and keys
const bars = [...document.querySelectorAll('#meter i')];
function meter(snd) { bars.forEach((b, i) => { b.style.transform = `scaleY(${.12 + snd.bands[i] * .88})`; b.style.background = snd.running ? 'var(--ink)' : 'var(--dim)'; }); }
function hud() {
  const t = tracker.state, a = audio.state;
  const cam = t.error ? `<span class="err">C camera · ${t.error}</span>` : t.active ? `<span class="on">C camera · ${t.loading ? 'loading model' : t.poses.length ? `body ×${t.poses.length}` : 'waiting for a body'}</span> · ${short(t.label)}` : 'C camera · off · the pointer draws';
  const mic = a.error ? `<span class="err">A sound · ${a.error}</span>` : a.running ? `<span class="on">A sound · ${a.suspended ? 'press any key' : a.gateOpen ? 'hearing' : 'below gate'}</span> · ${short(a.label)} · ${soundProfile().name}` : 'A sound · off';
  $('st-cam').innerHTML = cam;
  const es = echo.state;
  $('st-echo').innerHTML = es.error ? `<span class="err">E echo · ${es.error}</span>` : `<span class="${es.mode === 'off' ? '' : 'on'}">E echo · ${echo.label()}</span> · R degree · −/+ volume ${Math.round(es.volume * 100)}%`;
  $('st-mic').innerHTML = `${mic} <span id="meter">${bars.map(() => '<i></i>').join('')}</span>`;
  bars.splice(0, bars.length, ...document.querySelectorAll('#meter i'));
  const P = CONFIG.palettes[state.palette];
  $('st-scenes').innerHTML = CONFIG.scenes.map((sc, i) => `<span class="${i === state.scene ? 'on' : ''}">${i + 1} ${sc.name}${sceneOwn(i) ? '*' : ''}</span>`).join(' · ') + (state.drift ? ' · <span class="on">0 drift</span>' : ' · 0 drift');
  $('st-look').textContent = `P ${P.name} · [ ] memory ${Math.round((state.memory - R.memory.min) / (R.memory.max - R.memory.min) * 100)}% · G ghost ${state.ghost > .01 ? 'on' : 'off'} · V camera · M mirror${panel ? ` · ⇧ settings${panel.open ? ' open' : ''}` : ''}`;
  const Bc = BR, FX = CONFIG.effects;
  const lit = { heart: state.heart > .02, calm: state.calm > .05, trace: state.trace > .02, meet: state.meetQueue.length > 0, sparks: state.sparks.length > 0, thread: state.thread > .05, voice: performance.now() - state.voiceAt < 1500 };
  $('st-fx').innerHTML = `U chroma ${pick(FX.chroma, state.chroma).name} · L trail ${pick(FX.trail, state.trail).name} · T lines ${pick(FX.line, state.line).name} · <span class="${state.branches ? 'on' : ''}">B branches</span> ` +
    (state.branches ? BRANCH_KEYS.map((k, i) => `<span class="${!Bc[k].on || state.branchOff.has(k) ? 'off' : lit[k] ? 'on' : ''}">⇧${i + 1} ${Bc[k].name}</span>`).join(' · ') : 'off');
  $('st-fps').textContent = `${state.fps.toFixed(0)} fps · Q ${pick(CONFIG.quality, state.quality).name} · ${simW}×${simH}${halfFloat ? '' : ' · 8 bit'}${state.errors.length ? ' · ' + state.errors.join('; ') : ''} · F fullscreen · H hide · X all off`;
}
const short = s => (s || '').replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)/i, '').slice(0, 28);
let idleTimer = 0;
function wake() { document.body.classList.remove('idle'); clearTimeout(idleTimer); idleTimer = setTimeout(() => document.body.classList.add('idle'), CONFIG.hud.idleMs); }
addEventListener('pointermove', e => {
  if (e.target.closest?.('#panel')) { wake(); return; }
  const x = e.clientX / innerWidth, y = 1 - e.clientY / innerHeight, now = performance.now();
  const sp = Math.hypot(x - state.pointer.x, y - state.pointer.y) / Math.max(.001, (now - state.pointer.at) / 1000);
  state.pointer = { x, y, speed: clamp(sp * .4), at: now }; wake();
});
addEventListener('pointerdown', () => audio.resume());
addEventListener('dblclick', toggleFullscreen);
function toggleFullscreen() { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {}); }
async function startAll() {
  $('gate').classList.add('hidden');
  await Promise.all([tracker.state.active ? null : tracker.start(), audio.state.running ? null : audio.start()]);
  hud();
}
function stopAll() { tracker.stop(); audio.stop(); state.rings = []; state.kick = 0; hud(); }
$('start').addEventListener('click', startAll);
if (createPanel && !DEMO) panel = createPanel({ sections: panelSections, actions: tuneActions, onToggle: open => { if (open) Promise.all([tracker.list(), audio.list()]).then(() => panel.rebuild()).catch(() => {}); hud(); } });
addEventListener('keyup', e => panel?.onKeyUp(e));
addEventListener('keydown', e => {
  audio.resume(); wake();
  if (panel?.onKey(e)) { if (e.key !== 'Shift') { e.preventDefault(); hud(); } return; }
  const c = e.code, now = performance.now();
  if (e.shiftKey && /^Digit[1-9]$/.test(c) && BRANCH_KEYS[+c.slice(5) - 1]) {
    const k = BRANCH_KEYS[+c.slice(5) - 1]; state.branchOff.has(k) ? state.branchOff.delete(k) : state.branchOff.add(k);
    localStorage.setItem('mythtrace.wall.branchoff', JSON.stringify([...state.branchOff]));
  }
  else if (/^Digit[1-8]$/.test(c)) setScene(+c.slice(5) - 1, now);
  else if (c === 'KeyP') setPalette((state.palette + 1) % CONFIG.palettes.length, now);
  else if (c === 'Digit0') { state.drift = !state.drift; state.driftAt = now; }
  else if (c === 'KeyC') { tracker.state.active ? tracker.stop() : tracker.start(); $('gate').classList.add('hidden'); }
  else if (c === 'KeyA') { audio.state.running ? audio.stop() : audio.start(); $('gate').classList.add('hidden'); }
  else if (c === 'KeyV') tracker.cycle();
  else if (c === 'KeyE') echo.cycleMode(now);
  else if (c === 'KeyR') echo.cycleDegree();
  else if (c === 'Minus') echo.setVolume(echo.state.volume - .1);
  else if (c === 'Equal') echo.setVolume(echo.state.volume + .1);
  else if (c === 'KeyG') { const tg = CONFIG.scenes[Math.max(0, state.scene)].ghost; setSceneTune('ghost', state.ghost > .01 ? 0 : tg > .01 ? tg : 1); }
  else if (c === 'KeyM') setMirror(!state.mirror);
  else if (c === 'BracketLeft') setSceneTune('memory', +Math.max(R.memory.min, state.memory - R.memory.step).toFixed(4));
  else if (c === 'BracketRight') setSceneTune('memory', +Math.min(R.memory.max, state.memory + R.memory.step).toFixed(4));
  else if (c === 'KeyF') toggleFullscreen();
  else if (c === 'KeyH') document.body.classList.toggle('clean');
  else if (c === 'KeyQ') { state.quality = (state.quality + 1) % CONFIG.quality.length; localStorage.setItem('mythtrace.wall.quality', state.quality); resize(); }
  else if (c === 'KeyU') { state.chroma = (state.chroma + 1) % CONFIG.effects.chroma.length; localStorage.setItem('mythtrace.wall.chroma', state.chroma); }
  else if (c === 'KeyL') { state.trail = (state.trail + 1) % CONFIG.effects.trail.length; localStorage.setItem('mythtrace.wall.trail', state.trail); }
  else if (c === 'KeyT') { state.line = (state.line + 1) % CONFIG.effects.line.length; localStorage.setItem('mythtrace.wall.line', state.line); }
  else if (c === 'KeyB') { state.branches = !state.branches; localStorage.setItem('mythtrace.wall.branches', state.branches ? '1' : '0'); }
  else if (c === 'KeyX') stopAll();
  else if (c === 'Enter' || c === 'Space') startAll();
  else return;
  e.preventDefault(); hud();
});
setInterval(hud, 500);

// URL: ?cam=fuji picks a camera by label, ?auto=1 starts inputs when permission is already granted.
(async () => {
  const q = new URLSearchParams(location.search);
  // ?demo=1: landing background. No camera, no sound, scenes drift, the pointer draws.
  if (q.get('demo') === '1') {
    document.body.classList.add('clean'); $('gate').classList.add('hidden');
    state.drift = true; state.driftMs = 22000; state.driftAt = performance.now(); state.demo = true;
  }
  const sceneWant = q.get('scene') ?? (state.demo ? '0' : localStorage.getItem('mythtrace.wall.scene')) ?? '0';
  setScene(clamp(+sceneWant | 0, 0, CONFIG.scenes.length - 1));
  if (q.get('palette')) setPalette(clamp(+q.get('palette') - 1, 0, CONFIG.palettes.length - 1) | 0);
  if (q.get('drift') === '1') { state.drift = true; state.driftAt = performance.now(); }
  if (q.get('clean') === '1') document.body.classList.add('clean');
  if (q.get('quality')) { state.quality = CONFIG.quality.findIndex(x => x.name === q.get('quality') || x.field === +q.get('quality') || (q.get('quality') === 'native' && !x.field)); if (state.quality < 0) state.quality = CONFIG.defaultQuality; resize(); }
  if (q.get('chroma')) state.chroma = clamp(+q.get('chroma'), 0, CONFIG.effects.chroma.length - 1) | 0;
  const qb = q.get('branches');
  if (qb === '0') state.branches = false; else if (qb === '1') state.branches = true;
  else if (qb) { const want = qb.split(',').map(x => x.trim()); state.branches = true; state.branchOff = new Set(BRANCH_KEYS.filter(k => !want.includes(k))); }
  const qi = (key, list) => { const v = q.get(key); if (v == null) return -1; const i = list.findIndex(x => x.name === v); return i >= 0 ? i : clamp(+v | 0, 0, list.length - 1); };
  if (qi('trail', CONFIG.effects.trail) >= 0) state.trail = qi('trail', CONFIG.effects.trail);
  if (qi('line', CONFIG.effects.line) >= 0) state.line = qi('line', CONFIG.effects.line);
  // ?tune=memory:0.99,flow:0.0012 for the scene, ?btune=heart.size:0.6 for branch thresholds: played, not saved
  const pairs = (v, rows, fn) => (v || '').split(',').map(x => x.split(':')).forEach(([k, val]) => {
    const r = rows.find(p => p.key === k); if (r && val !== undefined && !Number.isNaN(+val)) fn(k, clamp(+val, r.min, r.max)); });
  pairs(q.get('tune'), CONFIG.panel.scene, setSceneTune);
  pairs(q.get('btune'), CONFIG.panel.branches, setBranchTune);
  if (q.get('sound')) { const n = CONFIG.audio.profiles.findIndex((pr, i) => pr.name === q.get('sound') || String(i) === q.get('sound')); if (n >= 0) setSoundTune('profile', n); }
  pairs(q.get('atune'), CONFIG.panel.audio, setSoundTune);
  if (q.get('mirror')) state.mirror = q.get('mirror') !== '0';
  const qres = CONFIG.camera.resolutions.findIndex(r => r.join('x') === q.get('res')); if (qres >= 0) state.cam.res = qres;
  const qfps = CONFIG.camera.rates.indexOf(+q.get('fps')); if (qfps >= 0) state.cam.fps = qfps;
  if (['off', 'auto', 'on'].includes(q.get('echo'))) echo.setMode(q.get('echo'));
  if (q.get('degree')) echo.setDegree(+q.get('degree') - 1);   // 1 Отражение · 2 Дрейф · 3 Распад, holds in echo=on
  const want = (q.get('cam') || '').toLowerCase();
  if (want) {
    const list = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
    const hit = list.find(d => d.label.toLowerCase().includes(want));
    if (hit) tracker.state.deviceId = hit.deviceId;
  }
  if (q.get('go') === '1') { startAll(); return; }   // kiosk launcher: permissions granted by the dedicated profile
  if (q.get('auto') === '1') {
    const granted = async n => (await navigator.permissions.query({ name: n }).catch(() => ({ state: 'prompt' }))).state === 'granted';
    if (await granted('camera') && await granted('microphone')) startAll();
  }
})();

window.__wall = { state, tracker, audio, echo, config: CONFIG, tune, BR, panel, look, target };
wake(); hud(); requestAnimationFrame(frame);
