import { bindFaceEcho } from './beacon-face-echo.js?v=face-rebound-20261205.1';
import { bindAutoFocus } from './beacon-auto-focus.js?v=auto-focus-20261205.2';

export const cameraMessages = {unavailable: 'Нет видеопотока', stopped: 'Камера остановлена', starting: 'Подключаю камеру…', preview: 'Выбран источник «Окно»'};

export function describeFaceGeometry({leftEye, rightEye, nose, roll}) {
  const [a, b] = leftEye.x <= rightEye.x ? [leftEye, rightEye] : [rightEye, leftEye];
  const dx = b.x - a.x, dy = b.y - a.y;
  const spanSquared = dx * dx + dy * dy;
  if (spanSquared < 1) return 'Лицо в кадре';
  const offset = ((nose.x - (a.x + b.x) / 2) * dx + (nose.y - (a.y + b.y) / 2) * dy) / spanSquared;
  const angle = Math.round(roll * 180 / Math.PI);
  const tilt = Math.abs(angle) < 5 ? 'глаза ровно' : 'наклон ' + Math.abs(angle) + '° ' + (angle > 0 ? 'вправо' : 'влево');
  const alignment = Math.abs(offset) < .14 ? 'нос по центру' : offset > 0 ? 'нос правее оси' : 'нос левее оси';
  return tilt + ' · ' + alignment;
}

export function bindFaceInput(root, walk, signal) {
  const mode = root.querySelector('[data-agent-mode]');
  const faceControls = root.querySelector('[data-face-controls]');
  const walkControls = root.querySelector('[data-walk-controls]');
  const toggle = root.querySelector('[data-face-toggle]');
  const status = root.querySelector('[data-face-status]');
  const echoToggle = root.querySelector('[data-face-echo]');
  const ns = 'http://www.w3.org/2000/svg';
  const layer = document.createElementNS(ns, 'svg');
  layer.id = 'mt-beacon-face';
  layer.setAttribute('aria-hidden', 'true');
  layer.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:1999;pointer-events:none;display:none';
  layer.innerHTML = '<g fill="none" stroke="#d9adff"><path stroke-opacity=".6"/><circle r="9"/><circle r="2" fill="#ecceff"/></g><text fill="#ecceff" font-family="monospace" font-size="12">AGENT.R</text>';
  const path = layer.querySelector('path');
  const circles = layer.querySelectorAll('circle');
  const label = layer.querySelector('text');
  document.body.append(layer);
  const echo = bindFaceEcho(layer, root.querySelector('[data-face-invite]'));
  const auto = bindAutoFocus(root, mode, signal);
  const autoStatus = root.querySelector('[data-auto-status]');
  const retry = root.querySelector('[data-camera-retry]');
  retry?.addEventListener('click', () => { void window.mythTraceStage?.retryCamera?.(); }, {signal});
  let echoEnabled = sessionStorage.getItem('mythTrace.faceEcho') === '1';
  echoToggle.setAttribute('aria-pressed', String(echoEnabled));
  function clearGeometry() {
    echo.reset();
    layer.style.display = 'none';
    path.removeAttribute('d');
    for (const c of circles) { c.removeAttribute('cx'); c.removeAttribute('cy'); }
    label.removeAttribute('x');
    label.removeAttribute('y');
  }

  let frame = 0, lastPaint = -Infinity;
  let enabled = sessionStorage.getItem('mythTrace.faceEnabled') !== '0';
  const remembered = sessionStorage.getItem('mythTrace.agentMode');
  mode.value = Array.from(mode.options).some(option => option.value === remembered) ? remembered : 'face';

  function setStatus(value) {
    if (status.textContent !== value) status.textContent = value;
  }
  function paint(time) {
    // Limit overlay work on camera-heavy scenes. Tracking has its own acquisition clock.
    const cameraState = window.mythTraceStage?.readCameraState?.().state;
    const cameraMessage = cameraMessages[cameraState];
    if (retry && retry.hidden !== (cameraState !== 'unavailable')) retry.hidden = cameraState !== 'unavailable';
    if (mode.value === 'auto') {
      auto.paint(time, cameraMessage);
    } else if (time - lastPaint >= 33) {
      lastPaint = time;
      const shape = cameraMessage ? null : window.mythTraceStage?.readFaceGeometry?.();
      if (shape) {
        const {leftEye: a, rightEye: b, mouth: m, nose: n} = shape;
        path.setAttribute('d', 'M'+a.x+' '+a.y+'L'+b.x+' '+b.y+'L'+n.x+' '+n.y+'ZM'+n.x+' '+n.y+'L'+m.x+' '+m.y);
        for (const c of circles) { c.setAttribute('cx', n.x); c.setAttribute('cy', n.y); }
        const anchor = echoEnabled ? echo.paint(shape, time) : n;
        path.setAttribute('stroke-opacity', echoEnabled ? '.22' : '.6');
        label.setAttribute('x', anchor.x + 14);
        label.setAttribute('y', anchor.y - 8);
        layer.style.display = 'block';
        setStatus(describeFaceGeometry(shape));
      } else {
        if (layer.style.display !== 'none') clearGeometry();
        setStatus(cameraMessage || 'Жду лицо в кадре');
      }
    }
    frame = requestAnimationFrame(paint);
  }
  function suspend() {
    cancelAnimationFrame(frame);
    frame = 0;
    clearGeometry();
    auto.reset();
    if (retry) retry.hidden = true;
    walk.suspend();
  }
  function resume() {
    suspend();
    const face = mode.value === 'face';
    faceControls.hidden = !face;
    const automatic = mode.value === 'auto', pointer = mode.value === 'pointer';
    walkControls.hidden = mode.value !== 'route';
    if (autoStatus) autoStatus.hidden = !(automatic || pointer);
    echoToggle.disabled = !enabled;
    toggle.textContent = enabled ? 'Стоп слежения' : 'Следить за лицом';
    toggle.setAttribute('aria-pressed', String(enabled));
    if (document.hidden) return;
    if (mode.value === 'route') { walk.resume(); return; }
    if (pointer) return;
    if (automatic) { paint(performance.now()); return; }
    if (!enabled) { setStatus('Слежение выключено'); return; }
    lastPaint = -Infinity;
    paint(performance.now());
  }
  echoToggle.addEventListener('click', () => {
    echoEnabled = !echoEnabled;
    sessionStorage.setItem('mythTrace.faceEcho', echoEnabled ? '1' : '0');
    echoToggle.setAttribute('aria-pressed', String(echoEnabled));
    resume();
  }, {signal});
  mode.addEventListener('change', () => {
    sessionStorage.setItem('mythTrace.agentMode', mode.value);
    resume();
  }, {signal});
  toggle.addEventListener('click', () => {
    enabled = !enabled;
    sessionStorage.setItem('mythTrace.faceEnabled', enabled ? '1' : '0');
    resume();
  }, {signal});
  return {resume, suspend, destroy() { suspend(); auto.destroy(); layer.remove(); walk.destroy(); }};
}
