import { CONFIG } from './config.js';

const settings = CONFIG.roomScore;
const fresh = (track, now) => !track.stale && track.score > 0 && now - track.lastSeen <= settings.freshnessMs;
const xy = point => [Number(point.x.toFixed(3)), Number(point.y.toFixed(3))];

export function measureRoom(frame, now) {
  const hands = frame.hands.filter(hand => fresh(hand, now) && hand.landmarks[8]);
  const face = frame.faces.find(track => fresh(track, now));
  const box = face?.bbox;
  return {
    fingers: hands.map(hand => ({id: hand.id, tip: xy(hand.landmarks[8]), pinch: hand.pinch})),
    face: box ? [box.x, box.y, box.w, box.h].map(n => Number(n.toFixed(3))) : null,
  };
}

export function createRoomScore() {
  let scene = 'field', candidate = '', candidateSince = 0, lastAt = null;
  let stroke = [], echo = [], releaseAt = -Infinity, pinched = false, lead = '';
  function sample(measure, now) {
    if (lastAt !== null && now - lastAt > settings.maxReviewGapMs) {
      stroke = []; echo = []; pinched = false; lead = ''; releaseAt = -Infinity;
      candidate = ''; scene = 'field';
    }
    lastAt = now;
    const finger = measure.fingers.find(item => item.id === lead) || measure.fingers[0];
    const same = finger && finger.id === lead;
    const down = Boolean(finger && finger.pinch >= (pinched && same ? settings.pinchOff : settings.pinchOn));
    if (!same) { stroke = []; pinched = false; }
    if (down) {
      stroke.push({at:now, point:finger.tip});
      stroke = stroke.filter(p => now - p.at <= settings.traceMs);
    } else if (pinched && same && stroke.length > 1) {
      const first = stroke[0].point;
      if (stroke.some(p => Math.hypot(p.point[0]-first[0], p.point[1]-first[1]) >= settings.minTrace)) {
        echo = stroke.map(p => p.point); releaseAt = now;
      }
      stroke = [];
    }
    lead = finger?.id || ''; pinched = down;
    const echoing = now - releaseAt < settings.traceMs;
    const next = down ? 'hold' : echoing ? 'release' : measure.fingers.length > 1 ? 'pair'
      : finger ? 'trace' : measure.face ? 'portrait' : 'field';
    if (next !== candidate) { candidate = next; candidateSince = now; }
    const changed = scene !== next && now - candidateSince >= settings.settleMs;
    if (changed) scene = next;
    const echoPoint = echoing && !down ? echo[Math.min(echo.length-1, Math.floor((now-releaseAt)/settings.traceMs*echo.length))] : null;
    return {scene, changed, echoPoint, line: down ? stroke.map(p => p.point) : echoing ? echo : []};
  }
  return {sample};
}

// Return only measurements close enough to the requested video frame.
export function sampleAt(samples, time) {
  let lo = 0, hi = samples.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (samples[mid].t <= time) lo = mid + 1;
    else hi = mid;
  }
  const sample = samples[lo - 1];
  return sample && time - sample.t <= settings.maxReviewGapMs ? sample : null;
}

export function roomMotifs(events) {
  const states = events.map(e => e.scene);
  const motifs = {};
  for (let i = 2; i < states.length; i++) {
    const seq = states.slice(i - 2, i + 1);
    // Loss of measured input breaks a phrase.
    if (!seq.includes('field')) {
      const key = seq.join(' / ');
      motifs[key] = (motifs[key] || 0) + 1;
    }
  }
  return motifs;
}
