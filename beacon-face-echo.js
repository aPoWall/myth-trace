// One transient reference pose and one decaying displacement. Neither survives signal loss.
const CONFIG = Object.freeze({
  restMs: 1400,
  maxGapMs: 255,
  decayMs: 210,
  quietWidth: .018,
  tiltArm: .32,
  reboundGain: 1.65,
  maxReach: .78,
});

export function bindFaceEcho(layer, invitation) {
  const ns = layer.namespaceURI;
  const drawing = document.createElementNS(ns, 'g');
  drawing.setAttribute('data-echo-drawing', '');
  drawing.setAttribute('pointer-events', 'none');
  drawing.style.display = 'none';
  drawing.innerHTML = '<path data-echo-arc fill="#d9adff" fill-opacity=".09" stroke="#dcafff" stroke-width="1.6"/><circle data-echo-tip r="3" fill="#ead3ff"/>';
  layer.insertBefore(drawing, layer.querySelector('text'));
  const arc = drawing.querySelector('path');
  const tip = drawing.querySelector('circle');
  let reference = null;
  let previousTime = 0, lastMotion = 0;
  let offsetX = 0, offsetY = 0;

  function reset() {
    reference = null;
    previousTime = 0;
    offsetX = offsetY = 0;
    drawing.dataset.state = 'idle';
    drawing.style.display = 'none';
    arc.removeAttribute('d');
    tip.removeAttribute('cx');
    tip.removeAttribute('cy');
    invitation.hidden = true;
  }

  function paint(shape, time) {
    const {nose, leftEye, rightEye, mouth, width, roll, continuity} = shape;
    const eyeY = (leftEye.y + rightEye.y) / 2;
    // Rotation moves the end of a virtual lever even when the nose hardly translates.
    const x = nose.x + Math.sin(roll) * width * CONFIG.tiltArm;
    const y = nose.y + (mouth.y - eyeY) * .25;
    const handedness = Math.sign(rightEye.x - leftEye.x);
    const dt = time - previousTime;
    if (!reference || dt > CONFIG.maxGapMs || handedness !== reference.handedness || continuity !== reference.continuity) {
      offsetX = offsetY = 0;
      reference = {x, y, handedness, continuity};
      lastMotion = time;
      drawing.dataset.state = 'idle';
    } else {
      const decay = Math.exp(-dt / CONFIG.decayMs);
      offsetX *= decay;
      offsetY *= decay;
      const dx = x - reference.x, dy = y - reference.y;
      if (Math.hypot(dx, dy) >= Math.max(1, width * CONFIG.quietWidth)) {
        offsetX += dx * CONFIG.reboundGain;
        offsetY += dy * CONFIG.reboundGain;
        const scale = Math.min(1, width * CONFIG.maxReach / (Math.hypot(offsetX, offsetY) || 1));
        offsetX *= scale;
        offsetY *= scale;
        reference = {x, y, handedness, continuity};
        lastMotion = time;
        drawing.dataset.state = 'moving';
      } else if (time - lastMotion >= CONFIG.restMs) {
        drawing.dataset.state = 'still';
        offsetX = offsetY = 0;
      }
    }
    previousTime = time;
    const still = drawing.dataset.state === 'still';
    if (invitation.hidden === still) invitation.hidden = !still;

    // Bend two curves across the motion vector to form an opening, directional petal.
    const endX = nose.x + offsetX, endY = nose.y + offsetY;
    if (Math.hypot(offsetX, offsetY) >= 1) {
      const middleX = nose.x + offsetX * .55, middleY = nose.y + offsetY * .55;
      arc.setAttribute('d', 'M'+nose.x+' '+nose.y+' Q'+(middleX-offsetY*.42)+' '+(middleY+offsetX*.42)+' '+endX+' '+endY+
        ' Q'+(middleX+offsetY*.14)+' '+(middleY-offsetX*.14)+' '+nose.x+' '+nose.y+'Z');
    } else {
      const rx = Math.max(3, Math.min(9, width * .025));
      arc.setAttribute('d', 'M'+(nose.x-rx)+' '+nose.y+'a'+rx+' '+rx*.5+' 0 1 0 '+rx*2+' 0a'+rx+' '+rx*.5+' 0 1 0 '+(-rx*2)+' 0');
    }
    drawing.setAttribute('opacity', still ? '.42' : '.95');
    tip.setAttribute('cx', endX);
    tip.setAttribute('cy', endY);
    drawing.style.display = '';
    return {x: endX, y: endY};
  }
  reset();
  return {paint, reset};
}
