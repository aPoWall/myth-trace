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

// A measured phrase ends at the next change of scene. Field is a break in tracking.
function phraseKey(events, i) {
  const scenes = [events[i].scene, events[i + 1].scene, events[i + 2].scene];
  return scenes.includes('field') ? null : scenes.join(' / ');
}

export function roomMotifs(events) {
  const motifs = {};
  for (let i = 0; i + 2 < events.length; i++) {
    const key = phraseKey(events, i);
    if (key) motifs[key] = (motifs[key] || 0) + 1;
  }
  return motifs;
}

export function roomPhrases(takes, limit = 3) {
  const ordered = [...takes].sort((a, b) => a.time - b.time);
  const phrases = new Map();
  let changes = [];
  function finishRun(lastIndex) {
    for (let i = 0; i + 2 < changes.length; i++) {
      const key = phraseKey(changes, i);
      if (!key) continue;
      const end = changes[i + 3] || {index: lastIndex, t: ordered[lastIndex].duration};
      phrases.set(key, {key, count: (phrases.get(key)?.count || 0) + 1, start: changes[i], end});
    }
    changes = [];
  }
  for (const [index, take] of ordered.entries()) {
    const previous = ordered[index - 1];
    if (previous && (!take.session || take.session !== previous.session || !previous.events.length
      || !take.events.length || Math.abs(take.time - previous.time - previous.duration) > settings.maxReviewGapMs)) {
      finishRun(index - 1);
    }
    for (const event of take.events) {
      if (changes.at(-1)?.scene !== event.scene) changes.push({...event, index});
    }
  }
  finishRun(ordered.length - 1);
  return [...phrases.values()].sort((a, b) => b.count - a.count)
    .slice(0, limit).map(({key, count, start, end}) => {
      const parts = [];
      for (let i = start.index; i <= end.index; i++) {
        const from = i === start.index ? start.t : 0;
        const to = i === end.index ? end.t : ordered[i].duration;
        if (to > from) parts.push({id: ordered[i].id, from, to});
      }
      return {key, count, parts};
    }).filter(phrase => phrase.parts.length);
}
