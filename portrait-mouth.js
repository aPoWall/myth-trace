// Portrait halo uses the camera's measured jaw opening. A closed mouth arms
// the next attack so a newly acquired face or a resumed tab starts quietly.
export function createPortraitMouth() {
  let faceId = null, lastSeen = -Infinity, openedAt = null;
  let armed = false, voice = null;

  function release() {
    if (!voice) return;
    const { oscillator, gain } = voice;
    const now = gain.context.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setTargetAtTime(0, now, .025);
    oscillator.stop(now + .12);
    voice = null;
  }

  function reset() {
    release();
    faceId = null;
    lastSeen = -Infinity;
    armed = false;
    openedAt = null;
  }

  function update(face, time, bus) {
    const opening = face?.blendshapes?.jawOpen;
    const mouth = face?.features?.mouth;
    if (!Number.isFinite(opening) || !Number.isFinite(mouth?.x) || !Number.isFinite(mouth.y) ||
        !Number.isFinite(face.lastSeen) || time - face.lastSeen > 400) {
      reset();
      return false;
    }
    if (face.id !== faceId || face.lastSeen - lastSeen > 400 || face.lastSeen < lastSeen) reset();
    faceId = face.id;
    if (lastSeen === face.lastSeen) return Boolean(voice);
    lastSeen = face.lastSeen;
    if (opening <= .10) {
      release();
      armed = true;
      openedAt = null;
      return false;
    }
    if (!voice) {
      if (!armed || opening <= .24) { openedAt = null; return false; }
      openedAt ??= lastSeen;
      if (lastSeen - openedAt < 120) return false;
      const gain = bus.context.createGain();
      const oscillator = bus.context.createOscillator();
      gain.gain.value = 0;
      oscillator.type = 'sine';
      oscillator.frequency.value = 440;
      oscillator.connect(gain).connect(bus);
      oscillator.onended = () => {
        oscillator.disconnect();
        gain.disconnect();
        if (voice?.oscillator === oscillator) voice = null;
      };
      oscillator.start();
      voice = { oscillator, gain };
      armed = false;
    }
    const now = bus.context.currentTime;
    const level = .015 + .04 * Math.min(1, opening);
    voice.gain.gain.cancelScheduledValues(now);
    voice.gain.gain.setTargetAtTime(level, now, .08);
    // Expire on the audio clock as well if a background renderer stops ticking.
    voice.gain.gain.setTargetAtTime(0, now + .32, .03);
    voice.oscillator.stop(now + .45);
    return true;
  }

  function draw(ctx, face, width, height, color) {
    const point = face.features.mouth;
    const left = face.features['mouth.l'], right = face.features['mouth.r'];
    const shortSide = Math.min(width, height);
    const dx = (right?.x - left?.x) * width, dy = (right?.y - left?.y) * height;
    const span = Math.hypot(dx, dy);
    const radius = Number.isFinite(span) && span > 0
      ? Math.min(shortSide * .15, Math.max(shortSide * .012, span * .59))
      : shortSide * .045;
    const angle = Number.isFinite(span) ? Math.atan2(dy, dx) : 0;
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(point.x * width, point.y * height, radius,
      radius * (.15 + Math.min(1, face.blendshapes.jawOpen)), angle, 0, 2 * Math.PI);
    ctx.globalAlpha = .68;
    ctx.strokeStyle = '#10151a';
    ctx.lineWidth = 3.2;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.restore();
  }

  return { update, reset, draw };
}
