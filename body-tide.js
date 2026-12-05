// Follow vertical excursions within one fresh track. Each reversal starts from
// the previous high/low point, so holding still cannot repeat the last note.
export function createBodyTide(onBreak) {
  let track = null;

  function reset() {
    if (track) onBreak();
    track = null;
  }

  function observe(point, id, seen, time, travel, beatMs) {
    if (!Number.isFinite(point?.y) || !Number.isFinite(seen) || time - seen > 350) {
      reset();
      return null;
    }
    if (!track || track.id !== id || seen < track.seen || seen - track.seen > 350 ||
        Math.abs(point.y - track.raw) > .14) {
      reset();
      track = { id, seen, since: seen, raw: point.y, y: point.y, high: point.y,
        low: point.y, direction: null, next: seen };
      return null;
    }
    if (track.seen === seen) return null;
    const dt = seen - track.seen;
    track.seen = seen;
    track.raw = point.y;
    track.y += (point.y - track.y) * (1 - Math.exp(-dt / 85));
    const y = track.y;
    if (seen - track.since < 180) {
      track.high = track.low = y;
      return null;
    }
    track.high = Math.min(track.high, y);
    track.low = Math.max(track.low, y);
    if (seen < track.next) return null;
    let direction;
    if (track.direction !== 'falling' && y - track.high >= travel) direction = 'falling';
    else if (track.direction !== 'rising' && track.low - y >= travel) direction = 'rising';
    else return null;
    track.high = track.low = y;
    track.direction = direction;
    track.next = seen + beatMs * .5;
    return direction;
  }
  return { observe, reset, get id() { return track?.id; } };
}
