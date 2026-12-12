// Classic worker: the vendored MediaPipe loader uses importScripts.
// Camera pixels stay inside this browser; only landmarks and a small mask go back.
let CONFIG, pose;
async function init() {
  const V = await import(new URL(CONFIG.tracking.visionBundle, self.location.href).href);
  const files = await V.FilesetResolver.forVisionTasks(new URL(CONFIG.tracking.wasmRoot, self.location.href).href);
  pose = await V.PoseLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: new URL(CONFIG.tracking.poseModel, self.location.href).href, delegate: 'CPU' },
    runningMode: 'VIDEO',
    numPoses: CONFIG.tracking.numPoses,
    outputSegmentationMasks: true,
    minPoseDetectionConfidence: CONFIG.tracking.detectionConfidence,
    minPosePresenceConfidence: CONFIG.tracking.detectionConfidence,
    minTrackingConfidence: 0.45,
  });
}
self.onmessage = async ({ data }) => {
  if (data.type === 'init') {
    CONFIG = data.config;
    try { await init(); postMessage({ type: 'ready' }); }
    catch (e) { postMessage({ type: 'fatal', error: e.message }); }
    return;
  }
  if (data.type !== 'frame') return;
  const { bitmap, timestamp } = data;
  const out = { type: 'frame', timestamp, poses: [] };
  try {
    pose.detectForVideo(bitmap, timestamp, r => {
      out.poses = r.landmarks || [];
      if (r.segmentationMasks?.length) {
        const m = r.segmentationMasks[0], bytes = new Uint8Array(m.width * m.height);
        // Copy inside the callback, before MediaPipe releases the masks.
        for (const item of r.segmentationMasks) {
          const f = item.getAsFloat32Array();
          for (let i = 0; i < f.length; i++) { const v = f[i] * 255; if (v > bytes[i]) bytes[i] = v; }
        }
        out.mask = { width: m.width, height: m.height, bytes };
      }
    });
    postMessage(out, out.mask ? [out.mask.bytes.buffer] : []);
  } catch (e) {
    postMessage({ type: 'frame', timestamp, poses: [], error: e.message });
  } finally { bitmap.close(); }
};
