// Echo Wall (MythTrace family). Ambient wall: camera silhouette + room sound → ink field and echo.
// Self-contained: this file owns every Echo Wall constant; MythTrace config.js stays untouched.

export const CONFIG = Object.freeze({
  // The settings panel picks from these lists; the browser gets them as ideal values and may round to what the camera offers.
  camera: Object.freeze({
    resolutions: Object.freeze([[640, 360], [1280, 720], [1920, 1080]]),
    rates: Object.freeze([15, 24, 30, 60]),
    defaultResolution: 1,
    defaultRate: 2,
  }),
  tracking: Object.freeze({
    visionBundle: './vendor/mediapipe/vision_bundle.mjs',
    wasmRoot: './vendor/mediapipe/wasm',
    poseModel: './assets/models/pose_landmarker_lite.task',
    numPoses: 2,
    detectionConfidence: 0.4,
    intervalMs: 66,          // ~15 Hz into the worker, render stays at display rate
    holdMs: 900,             // pose/mask survive short dropouts
    frameWidth: 384,         // worker input; mask comes back at this size
    frameHeight: 216,
    handSmoothing: 0.45,
  }),
  audio: Object.freeze({
    fftSize: 2048,
    analyserSmoothing: 0.5,
    // Hz ranges: bass, low-mid, mid, high
    bands: Object.freeze([[30, 140], [140, 600], [600, 2600], [2600, 11000]]),
    peakDecay: 0.9985,       // adaptive gain: works for quiet room and loud speaker alike
    floorRise: 0.0008,
    attack: 0.55,
    release: 0.12,
    onsetRatio: 1.5,
    onsetMin: 0.12,
    onsetCooldownMs: 170,
    // Sound presets for the settings panel: sensitivity scales the adaptive bands, the gate (dBFS) mutes room hum,
    // split (Hz) is the edge between bass (flow, rings) and voice (mouth, voice branch).
    profiles: Object.freeze([
      Object.freeze({ name: 'room', gain: 1, gateDb: -62, split: 140 }),
      Object.freeze({ name: 'close voice', gain: 0.8, gateDb: -46, split: 90 }),
      Object.freeze({ name: 'loud concert', gain: 0.65, gateDb: -36, split: 120 }),
    ]),
    defaultProfile: 0,
    gateHoldMs: 250,         // the gate closes only after this long below the threshold
    meterDb: [-72, 0],       // level meter range in the panel
  }),
  render: Object.freeze({
    simScale: 0.5,
    maxDpr: 1,
    demoDpr: 0.5,            // ?demo=1 landing background
    demoFps: 30,
    memory: Object.freeze({ min: 0.95, max: 0.997, initial: 0.993, step: 0.002 }),
    sedimentDecay: 0.9986,
    flow: 0.0011,            // base curl advection per frame (uv)
    bassFlow: 0.0028,
    bodyPush: 0.006,
    handSwirl: 0.0035,
    edgeInk: 0.16,
    motionInk: 0.35,
    bodyVoid: 0.12,          // the figure carves a dark void in the ink
    exposure: 1.1,
    bloom: 0.22,
    grain: 0.035,
    ghostInitial: 0.0,       // camera luma inside the silhouette, off by default
    rings: 4,
    ringSpeed: 0.55,
    ringLife: 1.6,
    emitBase: 0.15,          // wanderer/hand ink without sound; projector black needs a visible floor
    ambientFloor: 0.45,
    wanderers: 5,      // wanderers keep drawing at this share even with a body in frame
    idleAfterMs: 2200,
    idleFadeMs: 1500,
  }),
  echo: Object.freeze({
    defaultMode: 'off',      // off | auto | on; the wall launcher passes ?echo=auto
    volume: 0.7,
    bufferSec: 22,           // tape of room sound and silhouettes
    onSec: [35, 90],         // auto: echo windows…
    offSec: [25, 70],        // …and silent windows between them
    degreeWeights: [0.3, 0.4, 0.3],
    loudRatio: 1.7, loudMin: 0.004, loudSpacingSec: 0.5,
    tailSec: 2.5,
    degrees: Object.freeze([
      Object.freeze({ name: 'Reflection', back: [2, 6], dur: [1.2, 2.8], gap: [4, 9] }),
      Object.freeze({ name: 'Drift', back: [4, 14], dur: [1.5, 3.5], gap: [5, 12], semitones: [-5, -3, -2, 0, 0, 2, 3], reverseChance: 0.3 }),
      Object.freeze({ name: 'Decay', back: [3, 18], dur: [1.5, 3], gap: [6, 14], grains: [18, 48], semitones: [-12, -5, 0, 0, 7, 12], reverseChance: 0.4 }),
    ]),
    ink: 0.35,
  }),
  // Scenes: whole looks instead of sliders. Numbers crossfade over sceneFadeMs.
  // echo: 'off' | 'auto' | 0 | 1 | 2 (a number holds that degree on).
  sceneFadeMs: 2500,
  scenes: Object.freeze([
    Object.freeze({ name: 'Fog', palette: 0, memory: 0.994, flow: 0.0009, bassFlow: 0.0024, edgeInk: 0.14, motionInk: 0.5, bloom: 0.3, exposure: 1.1, grain: 0.03, ghost: 0, wanderers: 3, ambientFloor: 0.4, ringSpeed: 0.45, echo: 'auto' }),
    Object.freeze({ name: 'Etching', palette: 0, memory: 0.982, flow: 0.0006, bassFlow: 0.0016, edgeInk: 0.3, motionInk: 0.25, bloom: 0.08, exposure: 1.25, grain: 0.06, ghost: 0.8, wanderers: 2, ambientFloor: 0.3, ringSpeed: 0.6, echo: 0 }),
    Object.freeze({ name: 'Embers', palette: 1, memory: 0.99, flow: 0.0012, bassFlow: 0.0042, edgeInk: 0.18, motionInk: 0.6, bloom: 0.4, exposure: 1.2, grain: 0.04, ghost: 0, wanderers: 4, ambientFloor: 0.5, ringSpeed: 0.7, echo: 1 }),
    Object.freeze({ name: 'Depth', palette: 2, memory: 0.996, flow: 0.0008, bassFlow: 0.002, edgeInk: 0.12, motionInk: 0.4, bloom: 0.35, exposure: 1.0, grain: 0.025, ghost: 0, wanderers: 5, ambientFloor: 0.55, ringSpeed: 0.35, echo: 'auto' }),
    Object.freeze({ name: 'Decay', palette: 3, memory: 0.988, flow: 0.0018, bassFlow: 0.0036, edgeInk: 0.2, motionInk: 0.9, bloom: 0.25, exposure: 1.2, grain: 0.05, ghost: 0, wanderers: 5, ambientFloor: 0.5, ringSpeed: 0.8, echo: 2 }),
    Object.freeze({ name: 'Silence', palette: 0, memory: 0.992, flow: 0.0005, bassFlow: 0.001, edgeInk: 0.1, motionInk: 0.3, bloom: 0.18, exposure: 0.95, grain: 0.03, ghost: 0, wanderers: 1, ambientFloor: 0.25, ringSpeed: 0.3, echo: 'off' }),
    Object.freeze({ name: 'Dust', palette: 0, memory: 0.997, flow: 0.0004, bassFlow: 0.0012, edgeInk: 0.04, motionInk: 0.45, bloom: 0.05, exposure: 0.85, grain: 0.13, ghost: 0, wanderers: 9, ambientFloor: 0.7, ringSpeed: 0.5, echo: 'auto' }),
    Object.freeze({ name: 'Flame', palette: 1, memory: 0.98, flow: 0.0024, bassFlow: 0.0055, edgeInk: 0.42, motionInk: 0.18, bloom: 0.45, exposure: 1.05, grain: 0.03, ghost: 0, wanderers: 3, ambientFloor: 0.4, ringSpeed: 0.9, echo: 2 }),
  ]),
  // Russian scene names before 12.12: saved own versions under these names move to the English names in the same order.
  sceneFormerNames: Object.freeze(['Туман', 'Офорт', 'Угли', 'Глубина', 'Распад', 'Тишина', 'Пыль', 'Пламя']),
  // Q cycles render quality: the field is simulated at `field` lines (0 = every canvas pixel).
  // `ss` renders the canvas at least that many pixels per screen pixel, so the top level is sharper than the screen even on a 1080p projector.
  quality: Object.freeze([
    Object.freeze({ name: '540', field: 540, dpr: 1, ss: 1 }),
    Object.freeze({ name: '720', field: 720, dpr: 1, ss: 1 }),
    Object.freeze({ name: '1080', field: 1080, dpr: 1.5, ss: 1 }),
    Object.freeze({ name: 'native×2', field: 0, dpr: 2, ss: 2 }),
  ]),
  defaultQuality: 1,
  // Effects are templates, cycled by key, remembered between sessions.
  effects: Object.freeze({
    chroma: Object.freeze([           // U: colour split that breathes with the bass
      Object.freeze({ name: 'off', base: 0, bass: 0 }),
      Object.freeze({ name: 'subtle', base: 0.0015, bass: 0.006 }),
      Object.freeze({ name: 'strong', base: 0.003, bass: 0.018 }),
    ]),
    trail: Object.freeze([            // L: how long the soft forms of the branches linger and stretch
      Object.freeze({ name: 'off', k: 0 }),
      Object.freeze({ name: 'short', k: 0.6 }),
      Object.freeze({ name: 'long', k: 1.6 }),
    ]),
    line: Object.freeze([             // T: width and softness of the branch lines (rings, sparks, thread, trace)
      Object.freeze({ name: 'thin', w: 0.6 }),
      Object.freeze({ name: 'soft', w: 1 }),
      Object.freeze({ name: 'wide', w: 1.9 }),
    ]),
    defaultTrail: 1,
    defaultLine: 1,
  }),
  // Score branches: presence, pause and leaving. B toggles them all, Shift+1…7 one by one, each also has its own `on`.
  branches: Object.freeze({
    confirmMs: 500,                   // the body must hold this long before branches believe it
    loseMs: 1600,                     // and be gone this long before they let it go
    minVisibility: 0.4,               // nose and shoulders below this visibility do not count
    hiddenHipDrop: 1.5,               // hips out of view: they sit this many shoulder widths below the shoulders
    stillSpeed: 0.14,                 // torso speed, screen heights per second, below it the person stands
    handStill: 0.4,                  // hand speed ceiling for standing
    heart: Object.freeze({ on: true, name: 'heart', confidentMs: 3000, stillMs: 500, growPerSec: 0.9, fallPerSec: 0.3, lostPerSec: 0.4, bpm: 66,
      core: '#ffc46b', flame: '#ff2a12', size: 0.5,       // size: share of torso height at full growth
      trailFollow: [2.2, 0.8], trailAmt: [0.45, 0.25] }),   // two afterglow hearts lag behind the chest when it moves
    meet: Object.freeze({ on: true, name: 'meeting', absentMs: 8000, rings: 3, ringGapMs: 260, kick: 0.8 }),
    calm: Object.freeze({ on: true, name: 'calm', stillMs: 12000, flowMul: 0.25, inkMul: 1.8, easePerSec: 0.25 }),
    trace: Object.freeze({ on: true, name: 'trace', presentMs: 10000, holdMs: 7000, glow: 0.9, trailHold: 0.8 }),   // trailHold: extra hold per unit of the trail template
    sparks: Object.freeze({ on: true, name: 'sparks', handSpeed: 0.55, handSettled: 0.9, perBurst: 4, lifeSec: 0.9, speed: 0.55, drag: 2.2, max: 16, cooldownMs: 120,
      streakSec: 0.12 }),             // streak length in seconds of flight, times the trail template
    thread: Object.freeze({ on: true, name: 'thread', breakDist: 0.75, easePerSec: 1.5, wobble: 0.025, sag: 0.14 }),   // sag: drop of the curve per unit of distance
    voice: Object.freeze({ on: true, name: 'voice', level: 0.6, holdMs: 500, cooldownMs: 6000, quiet: 0.25, quietMs: 1500 }),   // a phrase out of a quiet room, steady music does not count
  }),
  // Face: pose points 0–10 (nose, eyes, ears, mouth corners) drawn as thin ink over the silhouette and kept in the trace.
  face: Object.freeze({ amount: 0.85, minVisibility: 0.5, upright: 0.2,   // upright: shoulders→nose must point at least this much up the screen
    smoothPerSec: 12, eye: 0.22, mouthOpen: 0.35, head: 0.62 }),
  // Overlaps: layers earlier in `order` duck the later ones, so heart, thread, echo and sparks never pile into one blur.
  // edge: sparks and echo silhouettes fade in this margin of the screen as they fly out.
  mix: Object.freeze({ order: Object.freeze(['heart', 'thread', 'trace', 'echo', 'sparks', 'rings']), duck: 0.5, easePerSec: 3, edge: 0.07 }),
  hud: Object.freeze({ idleMs: 3500 }),
  // Settings panel (Shift tap or Shift+C): fine tuning on top of the scene templates.
  // Scene rows are stored per scene name, sound and branch rows once for all scenes. fmt: 's' ms as seconds, 'db', 'hz'.
  panel: Object.freeze({
    tapMs: 350,               // a bare Shift shorter than this opens and closes the panel
    coarse: 10,               // Shift+arrow moves this many steps
    scene: Object.freeze([
      Object.freeze({ key: 'memory', name: 'memory', min: 0.95, max: 0.997, step: 0.001 }),
      Object.freeze({ key: 'flow', name: 'flow', min: 0, max: 0.006, step: 0.0001 }),
      Object.freeze({ key: 'bassFlow', name: 'bass flow', min: 0, max: 0.008, step: 0.0001 }),
      Object.freeze({ key: 'edgeInk', name: 'outline ink', min: 0, max: 0.6, step: 0.01 }),
      Object.freeze({ key: 'motionInk', name: 'motion ink', min: 0, max: 1.2, step: 0.01 }),
      Object.freeze({ key: 'bloom', name: 'glow', min: 0, max: 0.8, step: 0.01 }),
      Object.freeze({ key: 'exposure', name: 'exposure', min: 0.5, max: 1.6, step: 0.01 }),
      Object.freeze({ key: 'grain', name: 'grain', min: 0, max: 0.2, step: 0.005 }),
      Object.freeze({ key: 'ghost', name: 'ghost', min: 0, max: 1, step: 0.05 }),
      Object.freeze({ key: 'wanderers', name: 'streams', min: 0, max: 9, step: 1 }),
      Object.freeze({ key: 'ambientFloor', name: 'streams with people', min: 0, max: 1, step: 0.05 }),
      Object.freeze({ key: 'ringSpeed', name: 'ring speed', min: 0.1, max: 1.5, step: 0.05 }),
    ]),
    audio: Object.freeze([
      Object.freeze({ key: 'gain', name: 'sensitivity', min: 0.3, max: 3, step: 0.05 }),
      Object.freeze({ key: 'gateDb', name: 'noise gate', min: -80, max: -20, step: 1, fmt: 'db' }),
      Object.freeze({ key: 'split', name: 'bass / voice split', min: 60, max: 300, step: 10, fmt: 'hz' }),
    ]),
    branches: Object.freeze([
      Object.freeze({ key: 'confirmMs', name: 'body confirmed after', min: 0, max: 3000, step: 100, fmt: 's' }),
      Object.freeze({ key: 'loseMs', name: 'body lost after', min: 200, max: 5000, step: 100, fmt: 's' }),
      Object.freeze({ key: 'minVisibility', name: 'point visibility', min: 0.1, max: 0.9, step: 0.05 }),
      Object.freeze({ key: 'stillSpeed', name: 'body still below', min: 0.02, max: 0.5, step: 0.01 }),
      Object.freeze({ key: 'handStill', name: 'hands still below', min: 0.05, max: 1, step: 0.05 }),
      Object.freeze({ key: 'heart.confidentMs', name: 'heart · in frame', min: 0, max: 15000, step: 500, fmt: 's' }),
      Object.freeze({ key: 'heart.stillMs', name: 'heart · standing', min: 0, max: 5000, step: 100, fmt: 's' }),
      Object.freeze({ key: 'heart.growPerSec', name: 'heart · growth', min: 0.1, max: 3, step: 0.1 }),
      Object.freeze({ key: 'heart.size', name: 'heart · size', min: 0.2, max: 1, step: 0.05 }),
      Object.freeze({ key: 'heart.bpm', name: 'heart · bpm', min: 40, max: 140, step: 2 }),
      Object.freeze({ key: 'meet.absentMs', name: 'meeting · empty room', min: 1000, max: 30000, step: 1000, fmt: 's' }),
      Object.freeze({ key: 'calm.stillMs', name: 'calm · standing', min: 2000, max: 40000, step: 1000, fmt: 's' }),
      Object.freeze({ key: 'trace.presentMs', name: 'trace · in frame', min: 2000, max: 30000, step: 1000, fmt: 's' }),
      Object.freeze({ key: 'trace.holdMs', name: 'trace · holds', min: 1000, max: 20000, step: 500, fmt: 's' }),
      Object.freeze({ key: 'sparks.handSpeed', name: 'sparks · swing', min: 0.2, max: 1.5, step: 0.05 }),
      Object.freeze({ key: 'thread.breakDist', name: 'thread · breaks at', min: 0.2, max: 1.5, step: 0.05 }),
      Object.freeze({ key: 'voice.level', name: 'voice · loudness', min: 0.2, max: 1, step: 0.05 }),
      Object.freeze({ key: 'voice.cooldownMs', name: 'voice · cooldown', min: 1000, max: 20000, step: 500, fmt: 's' }),
    ]),
  }),
  chapterMs: 180000,         // auto palette drift when enabled
  paletteFadeMs: 6000,
  palettes: Object.freeze([
    Object.freeze({ name: 'Bone', bg: '#07080a', a: '#e1e6eb', b: '#8fa3b8', c: '#f3efe6' }),
    Object.freeze({ name: 'Embers', bg: '#090606', a: '#e8e2d6', b: '#c2462e', c: '#f0b35a' }),
    Object.freeze({ name: 'Depth', bg: '#04060c', a: '#9fd3ff', b: '#3a5cff', c: '#e1e6eb' }),
    Object.freeze({ name: 'Pigment', bg: '#070509', a: '#e6dcf2', b: '#b23a8c', c: '#39c6b4' }),
  ]),
});

export const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
