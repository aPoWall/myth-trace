// Only the latest measured sample of currently visible candidates is kept in RAM.
const CONFIG = Object.freeze({holdMs: 500, challengeMs: 160, lossMs: 160, margin: .14, smoothMs: 135});

export function createFocusSelector() {
  const history = new Map();
  let selected = '', selectedAt = 0, challenger = '', challengeAt = 0;
  let missing = '', missingAt = 0;
  function reset() {
    selected = challenger = missing = '';
    history.clear();
  }
  function update(samples, time) {
    const present = new Set(samples.map(sample => sample.id));
    for (const id of history.keys()) if (!present.has(id)) history.delete(id);
    const ranked = samples.map(sample => {
      let last = history.get(sample.id);
      if (!last || last.continuity !== sample.continuity || sample.lastSeen < last.at || sample.lastSeen - last.at > sample.maxAge) {
        last = {x: sample.x, y: sample.y, at: sample.lastSeen, since: sample.lastSeen, speed: 0, continuity: sample.continuity};
        history.set(sample.id, last);
      } else if (sample.lastSeen > last.at) {
        const dt = sample.lastSeen - last.at;
        const speed = Math.hypot(sample.x - last.x, sample.y - last.y) / sample.size * 1000 / dt;
        last.speed += (Math.min(speed, 4) - last.speed) * (1 - Math.exp(-dt / CONFIG.smoothMs));
        Object.assign(last, {x: sample.x, y: sample.y, at: sample.lastSeen});
      }
      const motion = Math.min(1, last.speed / 1.15);
      const freshness = Math.max(0, 1 - (time - sample.lastSeen) / sample.maxAge);
      const stability = Math.min(1, Math.max(0, sample.lastSeen - last.since) / 400);
      const base = sample.id === 'nose' ? .19 : sample.id.startsWith('palm.') ? .11 : .04;
      const score = base + .37 * sample.quality + .09 * freshness + .13 * stability + .68 * motion
        + (sample.raised ? .20 * motion : 0);
      const reason = motion > .18 ? (sample.raised ? 'поднятая рука в движении' : 'движение относительно размера')
        : stability >= .5 ? 'устойчивый сигнал' : 'свежий уверенный сигнал';
      return {...sample, score, reason};
    }).sort((a, b) => b.score - a.score);
    let current = ranked.find(sample => sample.id === selected);
    if (selected && !current) {
      missing = selected; missingAt = time;
      selected = challenger = '';
    }
    const best = ranked[0];
    if (!best) return null;
    if (!current) {
      // Brief occlusion hides the marker but lets the same anchor recover its place.
      if (missing && time - missingAt < CONFIG.lossMs) {
        current = ranked.find(sample => sample.id === missing);
        if (!current) return null;
      } else current = best;
      selected = current.id; selectedAt = time; missing = challenger = '';
    } else if (best.id !== current.id && best.score >= current.score + CONFIG.margin) {
      if (challenger !== best.id) { challenger = best.id; challengeAt = time; }
      if (time - selectedAt >= CONFIG.holdMs && time - challengeAt >= CONFIG.challengeMs) {
        current = best; selected = current.id; selectedAt = time; challenger = '';
      }
    } else challenger = '';
    return current;
  }
  return {update, reset};
}

const focusMarks = Object.freeze({
  face: 'M-10 0a10 10 0 1 0 20 0a10 10 0 1 0 -20 0',
  hand: 'M-9 5L0 -7L9 5 M-6 10L0 3L6 10',
  pose: 'M0 -15V15 M-9 0H9',
  object: 'M-12 -5V-12H-5 M5 -12H12V-5 M12 5V12H5 M-5 12H-12V5',
  pointer: 'M-8 0H8 M0 -8V8',
});

export function bindAutoFocus(root, mode, signal) {
  const selector = createFocusSelector();
  const status = root.querySelector('[data-auto-status]');
  const layer = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  layer.id = 'mt-beacon-auto';
  layer.setAttribute('aria-hidden', 'true');
  layer.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:1999;display:none';
  layer.innerHTML = '<g fill="none" stroke="#d9adff"><path data-focus-mark/><circle r="2" fill="#ecceff"/><text x="15" y="-9" fill="#ecceff" stroke="none" font-family="monospace" font-size="12">AGENT.R</text></g>';
  document.body.append(layer);
  const marker = layer.firstElementChild;
  const outline = marker.querySelector('path');
  function show(target, message) {
    if (status && status.textContent !== message) status.textContent = message;
    if (target) {
      if (layer.dataset.source !== target.source) {
        layer.dataset.source = target.source;
        outline.setAttribute('d', focusMarks[target.source]);
      }
      layer.dataset.target = target.id;
      marker.setAttribute('transform', 'translate('+target.x+' '+target.y+')');
      layer.style.display = 'block';
    } else {
      delete layer.dataset.target;
      marker.removeAttribute('transform');
      layer.style.display = 'none';
    }
  }
  function paint(time, cameraMessage) {
    if (cameraMessage) {
      selector.reset();
      show(null, cameraMessage);
      return;
    }
    const target = selector.update(window.mythTraceStage?.readFocusAnchors?.() || [], time);
    show(target, target ? target.label + ' · ' + target.reason : 'Жду измеренную цель');
  }
  function reset() {
    selector.reset();
    show(null, mode.value === 'pointer' ? 'Проведи указателем по сцене' : 'Жду измеренную цель');
  }
  // Pointer is its own manually selected input. No pointer listener feeds the selector.
  const stage = document.querySelector('#stage');
  stage?.addEventListener('pointermove', event => {
    if (mode.value === 'pointer' && !document.hidden && event.isTrusted) {
      show({id: 'pointer', source: 'pointer', x: event.clientX, y: event.clientY}, 'Указатель · ручной ввод');
    }
  }, {signal});
  stage?.addEventListener('pointerleave', () => { if (mode.value === 'pointer') reset(); }, {signal});
  return {paint, reset, destroy() { selector.reset(); layer.remove(); }};
}
