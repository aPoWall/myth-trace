import { bindFaceInput, cameraMessages } from './beacon-face-input.js?v=face-input-20261205.5';
import { readRecordingState } from './recording-state.js';

const recordingNames = { video:'ВИДЕО', 'voice-loop':'ГОЛОС', sampler:'СЕМПЛ', 'voice-game':'ФРАЗА', score:'ПАРТИТУРА', geometry:'ГЕОМЕТРИЯ' };

const CONFIG = {
  storageKey: 'mythTrace.beaconLive',
  tempoStorageKey: 'mythTrace.beaconTempo',
  walkStorageKey: 'mythTrace.beaconPalmWalk',
  defaultTempo: 60,
  // These DOM identifiers and version markers are shared with the existing Beacon Live 1.3.0.
  hostId: 'mt-aside-beacon-live',
  routeId: 'mt-beacon-palm-walk',
  companionVersion: '1.1.0',
  palmWalkVersion: '1.2.0',
  watchVersion: '1.3.0',
  refreshMs: 500,
  tapResetMs: 2500,
  maxTaps: 6,
  walkScale: 1000,
  pointerOffset: .23,
  walkPlaces: [[.28, .52], [.45, .29], [.65, .45], [.49, .68]],
  walkBlocks: [['Palm', .36], ['Arc', .58], ['Mesh', .74], ['Rest', .26]],
  watchWindowMs: 1000,
  lagFps: 24,
  normalFps: 28,
  lagWindows: 3,
  recoveryWindows: 2,
};

const panelMarkup = `
  <style>
    :host { color-scheme: dark; }
    * { box-sizing: border-box; }
    .box {
      width: min(244px, calc(100vw - 24px));
      font: 13px/1.35 system-ui;
      color: #f5f4ed;
      background: #111917f5;
      border: 1px solid #546b61;
      border-radius: 12px;
      box-shadow: 0 6px 26px #0006;
      overflow: hidden;
    }
    header { display: flex; align-items: center; gap: 8px; padding: 8px 11px; }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: #a5e0b7; }
    b, small, time, button { font: 600 10px/1.3 ui-monospace, monospace; letter-spacing: .03em; }
    time { margin-left: auto; color: #b8c5bc; }
    button {
      background: #26332c;
      color: #f3f5ed;
      border: 1px solid #506459;
      border-radius: 5px;
      padding: 4px 7px;
      cursor: pointer;
    }
    button:focus-visible { outline: 2px solid #dbdb92; }
    main { padding: 9px 12px 12px; border-top: 1px solid #39483e; }
    small { color: #bad0c1; display: block; }
    strong { font: 600 15px/1.3 system-ui; display: block; margin: 7px 0 11px; }
    .bar { display: flex; align-items: center; justify-content: space-between; }
    .rec { color: #ffb6a9; }
    .mini { width: auto; }
    .mini main { display: none; }
    main { max-height: calc(76dvh - 56px); overflow-y: auto; overscroll-behavior: contain; }
    #sources { display: grid; gap: 5px; margin-top: 8px; }
    #sources[hidden], #sources button[hidden] { display: none; }
    #sources button { text-align: left; }
    #score { margin-top: 9px; padding-top: 8px; border-top: 1px solid #536059; }
    #score .bar { gap: 6px; }
    #score button { flex-shrink: 0; }
    #score button[aria-pressed="true"] { border-color: #9bc6ad; }
    [data-hud-score-reply]:not(:empty) { margin-top: 5px; font-size: 11px; }
    #pw { margin-top: 10px; padding-top: 9px; border-top: 1px solid #536059; color: #dec9fb; }
    #pw .head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font: 600 10px ui-monospace, monospace;
      letter-spacing: .08em;
    }
    #pw [hidden] { display: none; }
    #pw select { font: inherit; background: #292435; color: #dec9fb; border: 1px solid #536059; padding: 3px; }
    #pw p { font: 11px/1.35 system-ui; color: #d4cbdc; margin: 5px 0; }
    #pw .blocks { display: flex; gap: 3px; margin: 6px 0; }
    #pw button { font-size: 10px; }
    #pw .blocks button { flex: 1; padding: 5px 0; background: #292435; color: #cbbbd8; }
    #pw .blocks [aria-pressed="true"] { background: #68438b; border-color: #dcacf7; color: white; }
    #pw .actions { display: flex; gap: 4px; }
    #pw-watch { display: block; margin: 7px 0 0; color: #d4cbdd; font: 11px/1.35 system-ui; }
  </style>
  <div class="box">
    <header>
      <i class="dot" aria-hidden="true"></i><b>BEACON LIVE</b><time></time>
      <button id="fold" type="button" aria-label="Свернуть Beacon" aria-expanded="true">−</button>
    </header>
    <main>
      <small id="scene"></small><strong id="cue"></strong>
      <div class="bar">
        <small id="rec"></small>
        <button id="tap" type="button" title="Нажми несколько раз в ритм. Только измерение, без звука.">Tap BPM</button>
      </div>
      <div id="sources" role="group" aria-label="Источники звука" hidden>
        <button type="button" data-stop-source="sector" hidden></button>
        <button type="button" data-stop-source="arrangement" hidden></button>
        <button type="button" data-stop-source="loop" hidden></button>
      </div>
      <section id="score" aria-label="Музыкальное сопровождение" hidden>
        <div class="bar">
          <small data-hud-score-status></small>
          <button type="button" data-hud-score-toggle aria-pressed="false">Пуск музыки</button>
        </div>
        <small data-hud-score-reply></small>
      </section>
      <section id="pw">
        <div class="head"><label for="agent-mode">AGENT INPUT</label>
          <select id="agent-mode" data-agent-mode><option value="face">Лицо</option><option value="auto">Авто</option><option value="pointer">Указатель</option><option value="route">Palm Walk</option></select>
        </div>
        <p data-auto-status hidden></p>
        <button type="button" data-camera-retry hidden title="Повторно подключить выбранную камеру">Retry</button>
        <div data-face-controls>
          <p data-face-status></p>
          <div class="blocks"><button type="button" data-face-toggle>Следить за лицом</button><button type="button" data-face-echo aria-pressed="false">Эхо жеста</button></div>
          <p data-face-invite role="status" hidden>Наклони голову и вернись в центр.</p>
        </div>
        <div data-walk-controls hidden>
        <div class="blocks" role="group" aria-label="Блоки геометрии"></div>
        <p data-walk-status></p>
        <div class="actions">
          <button type="button" data-run>Пуск</button>
          <button type="button" data-step>Шаг</button>
          <button type="button" data-geom title="Предложить силу геометрии через пульт сцены">Геометрия ↗</button>
        </div>
        </div>
        <small id="pw-watch" role="status"></small>
      </section>
    </main>
  </div>`;

const route = `
  <style>
    .traveler { transition: transform 680ms ease-in-out; }
    @media (prefers-reduced-motion: reduce) { .traveler { transition: none; } }
  </style>
  <g stroke="#d5a5fc" fill="none">
    <polyline stroke-width="1.3" stroke-dasharray="3 7" opacity=".55"/>
    <g class="pins"></g>
    <g class="traveler">
      <circle r="15" opacity=".65"/>
      <circle r="5" fill="#d9adff"/>
      <text x="19" y="4" stroke="none" fill="#ecceff" font-family="monospace" font-size="12">AGENT.R</text>
    </g>
  </g>`;

const clock = new Intl.DateTimeFormat('ru-RU', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});
const STAGE_EVENTS = ['pointerdown', 'pointerup', 'pointermove', 'click', 'dblclick', 'keydown', 'keyup', 'wheel'];
const stageStatus = () => document.querySelector('#stage-live-status')?.textContent.trim() || '';

function text(node, value) {
  if (node.textContent !== value) node.textContent = value;
}

function readScene() {
  const button = document.querySelector('#stage-workflows [aria-pressed="true"][data-workflow]');
  const title = document.title.match(/^(.+?)\s*·\s*Myth Trace(?:\s*\/|$)/i)?.[1]?.trim();
  const active = button?.textContent.trim();
  const base = active || title || 'Сцена не указана';
  const demo = document.querySelector('#shaper-demo [data-demo-title]');
  const visible = demo?.getClientRects().length && !demo.closest('[hidden],[aria-hidden="true"]')
    && getComputedStyle(demo).visibility === 'visible';
  const mode = document.querySelector('#stage-mode')?.textContent.trim();
  const label = [base, visible ? demo.textContent.trim() : ''].filter(Boolean).join(' · ');
  return { active: base, label: mode ? `${label} / ${mode}` : label };
}

function cueFor(scene, signal) {
  if (/hand tracking lost/i.test(signal)) return 'Верни ладонь в кадр и задержи её на миг.';
  if (/kosmodrom/i.test(scene)) return 'Оставь паузу после радиосигнала и ответь одним движением.';
  if (/point lattice/i.test(scene)) return 'Медленно сдвинь указатель и проследи за поворотом решётки.';
  if (/hands/i.test(scene)) return 'Проведи пальцем через одну струну. Затем сделай паузу.';
  return signal || 'Следи за откликом сцены на одно медленное движение.';
}

function bindPalmWalk(root, signal, readTempo) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.id = CONFIG.routeId;
  svg.setAttribute('viewBox', `0 0 ${CONFIG.walkScale} ${CONFIG.walkScale}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:1999;pointer-events:none;display:none';
  svg.innerHTML = route;
  document.body.append(svg);

  const blockBar = root.querySelector('.blocks');
  const status = root.querySelector('[data-walk-status]');
  const play = root.querySelector('[data-run]');
  const step = root.querySelector('[data-step]');
  const proposal = root.querySelector('[data-geom]');
  const line = svg.querySelector('polyline');
  const pins = svg.querySelector('.pins');
  const traveler = svg.querySelector('.traveler');
  const blocks = CONFIG.walkBlocks;
  let index = 0;
  let running = readPreference(CONFIG.walkStorageKey, 'sessionStorage') === '1';
  let timer;
  let offsetX = 0;
  let offsetY = 0;

  const buttons = blocks.map(([name], blockIndex) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = name;
    button.addEventListener('click', () => select(blockIndex), { signal });
    blockBar.append(button);
    return button;
  });

  function draw() {
    const points = CONFIG.walkPlaces.map(([x, y]) => [
      Math.round(CONFIG.walkScale * (x + offsetX)),
      Math.round(CONFIG.walkScale * (y + offsetY)),
    ]);
    line.setAttribute('points', [...points, points[0]].map(point => point.join(',')).join(' '));
    pins.innerHTML = points.map(([x, y], i) =>
      `<rect x="${x - 4}" y="${y - 4}" width="8" height="8" fill="${i === index ? '#d9adff' : 'none'}"/>`).join('');
    traveler.style.transform = `translate(${points[index][0]}px,${points[index][1]}px)`;
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
    svg.dataset.block = blocks[index][0];
  }

  function show() {
    svg.style.display = 'block';
    draw();
    const [name, strength] = blocks[index];
    text(status, `${name} · ${Math.round(strength * 100)}% · ${readTempo()} BPM · ${running ? 'ходит' : 'шаг'}`);
  }

  function stop() {
    running = false;
    clearTimeout(timer);
    svg.style.display = 'none';
    text(play, 'Пуск');
    text(status, 'Остановлен · 4 блока, 2 доли на блок');
  }

  function schedule() {
    clearTimeout(timer);
    const duration = Math.max(500, Math.min(6000, 120_000 / readTempo()));
    timer = setTimeout(() => {
      if (document.hidden) {
        suspend();
        return;
      }
      index = (index + 1) % blocks.length;
      show();
      schedule();
    }, duration);
  }

  function suspend() {
    clearTimeout(timer);
    if (running) svg.style.display = 'none';
    else stop();
  }

  function resume() {
    if (!running) return;
    show();
    schedule();
  }

  function select(blockIndex) {
    index = blockIndex;
    show();
    if (running) schedule();
    else text(play, 'Скрыть');
  }

  play.addEventListener('click', () => {
    if (svg.style.display === 'block') {
      stop();
      writePreference(CONFIG.walkStorageKey, null, 'sessionStorage');
      return;
    }
    running = true;
    writePreference(CONFIG.walkStorageKey, '1', 'sessionStorage');
    text(play, 'Стоп');
    show();
    schedule();
  }, { signal });
  step.addEventListener('click', () => select((index + 1) % blocks.length), { signal });
  proposal.addEventListener('click', () => {
    const stage = window.mythTraceStage;
    if (!stage?.suggestStrength || !stage.observe) {
      text(status, 'В этой версии нет входа геометрии');
      return;
    }
    const current = stage.observe('Beacon');
    const [name, amount] = blocks[index];
    text(status, stage.suggestStrength('Beacon', current.scene, amount)
      ? `${name}: нажми Apply geometry ${Math.round(amount * 100)}% на сцене`
      : 'Предложение недоступно во время записи или смены сцены');
  }, { signal });
  document.addEventListener('pointermove', event => {
    if (!running || event.target?.tagName !== 'CANVAS') return;
    offsetX = (event.clientX / innerWidth - .5) * CONFIG.pointerOffset;
    offsetY = (event.clientY / innerHeight - .5) * CONFIG.pointerOffset;
    draw();
  }, { passive: true, signal });

  draw();
  if (running) text(play, 'Стоп');
  else stop();
  return { suspend, resume, destroy() { stop(); svg.remove(); } };
}

function bindPalmWatch(host, node) {
  const frameLabels = { warming: 'Замер', normal: 'Кадры в норме', lag: 'Просадка кадров', hidden: 'Вкладка скрыта' };
  const palmLabels = { lost: 'ладонь потеряна', active: 'ладонь активна', unknown: 'ладонь: нет данных' };
  let frameState = 'warming';
  let palm = 'unknown';
  let lastEvent = null;
  let raf = null;
  let start = null;
  let count = 0;
  let low = 0;
  let high = 0;
  let fps = null;

  function readPalm() {
    const status = stageStatus();
    if (/hand tracking lost|palm tracking lost/i.test(status)) return 'lost';
    if (/hands?\s*·\s*output active|hand tracking active|palm tracked/i.test(status)) return 'active';
    return 'unknown';
  }

  function publish() {
    if (lastEvent?.frames === frameState && lastEvent.palm === palm) return;
    const lagStarted = frameState === 'lag' && lastEvent?.frames !== 'lag';
    const at = new Date().toISOString();
    const measuredFps = frameState === 'normal' || frameState === 'lag' ? fps : null;
    lastEvent = Object.freeze({ at, frames: frameState, palm, fps: measuredFps });
    if (lagStarted) host.dataset.lastLag = JSON.stringify({ at, fps });
    text(node, frameState === 'hidden' ? frameLabels.hidden : `${frameLabels[frameState]} · ${palmLabels[palm]}`);
    node.title = lastEvent.at;
    host.dataset.watchEvent = JSON.stringify(lastEvent);
  }

  function watchFrame(timestamp) {
    if (start === null) {
      start = timestamp;
      count = 0;
    } else {
      count++;
      const elapsed = timestamp - start;
      if (elapsed >= CONFIG.watchWindowMs) {
        fps = Math.round(count * CONFIG.watchWindowMs / elapsed);
        low = fps < CONFIG.lagFps ? low + 1 : 0;
        high = fps >= CONFIG.normalFps ? high + 1 : 0;
        if (low >= CONFIG.lagWindows) frameState = 'lag';
        if (high >= CONFIG.recoveryWindows) frameState = 'normal';
        palm = readPalm();
        publish();
        start = timestamp;
        count = 0;
      }
    }
    raf = requestAnimationFrame(watchFrame);
  }

  function stop() {
    if (raf !== null) cancelAnimationFrame(raf);
    raf = null;
  }

  function updateVisibility() {
    stop();
    start = null;
    count = low = high = 0;
    fps = null;
    frameState = document.hidden ? 'hidden' : 'warming';
    palm = document.hidden ? 'unknown' : readPalm();
    publish();
    if (!document.hidden) raf = requestAnimationFrame(watchFrame);
  }

  const watch = Object.freeze({ get lastEvent() { return lastEvent; } });
  if (!Object.hasOwn(window, 'mythTraceBeaconWatch')) {
    Object.defineProperty(window, 'mythTraceBeaconWatch', { value: watch, configurable: true });
  }
  return {
    updateVisibility,
    destroy() {
      stop();
      if (window.mythTraceBeaconWatch === watch) delete window.mythTraceBeaconWatch;
    },
  };
}

function mountBeacon() {
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  const host = document.createElement('aside');
  host.id = CONFIG.hostId;
  host.dataset.beaconVersion = CONFIG.companionVersion;
  host.dataset.palmWalk = CONFIG.palmWalkVersion;
  host.dataset.watchVersion = CONFIG.watchVersion;
  host.setAttribute('aria-label', 'Beacon Live');
  host.style.cssText = 'all:initial!important;position:fixed!important;z-index:2147483600!important;right:12px!important;top:24%!important;max-width:calc(100vw - 24px)!important';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = panelMarkup;
  document.body.append(host);

  const sceneNode = root.querySelector('#scene');
  const cueNode = root.querySelector('#cue');
  const recordNode = root.querySelector('#rec');
  const clockNode = root.querySelector('time');
  const tap = root.querySelector('#tap');
  const fold = root.querySelector('#fold');
  const box = root.querySelector('.box');
  const scoreRow = root.querySelector('#score');
  const scoreLabel = root.querySelector('[data-hud-score-status]');
  const scoreToggle = root.querySelector('[data-hud-score-toggle]');
  const scoreReply = root.querySelector('[data-hud-score-reply]');
  const transport = document.querySelector('[data-score-start]');
  const entry = document.querySelector('#entry');
  const savedTempo = Number(readPreference(CONFIG.tempoStorageKey));
  const hasSavedTempo = Number.isSafeInteger(savedTempo) && savedTempo > 0;
  let tempo = hasSavedTempo ? savedTempo : CONFIG.defaultTempo;
  if (hasSavedTempo) text(tap, `${tempo} BPM`);
  let taps = [];
  let tick;
  const walk = bindFaceInput(root, bindPalmWalk(root, signal, () => tempo), signal);
  const watch = bindPalmWatch(host, root.querySelector('#pw-watch'));

  const sources = root.querySelector('#sources');
  const sectorStop = sources.querySelector('[data-stop-source="sector"]');
  const arrangementStop = sources.querySelector('[data-stop-source="arrangement"]');
  const loopStop = sources.querySelector('[data-stop-source="loop"]');

  function paintSources() {
    const state = window.mythTraceStage?.playback?.read();
    if (!state) { sources.hidden = true; return; }
    const {sector, arrangement, loopPhase} = state;
    sectorStop.hidden = !(sector.stage || sector.preview || sector.loading);
    const lanes = [sector.stage && 'сцена', sector.preview && 'предпрослушивание', sector.loading && 'загрузка'].filter(Boolean);
    text(sectorStop, 'Стоп семплов · ' + lanes.join(' + '));
    arrangementStop.hidden = !arrangement;
    if (arrangement) text(arrangementStop, 'Стоп партитуры · ' + arrangement.id + (arrangement.playing ? '' : ' · запуск'));
    const recordingLoop = ['requesting', 'recording', 'finishing'].includes(loopPhase);
    loopStop.hidden = !['starting', 'playing'].includes(loopPhase) && !recordingLoop;
    loopStop.disabled = recordingLoop;
    text(loopStop, recordingLoop ? 'Петля · идёт запись или подготовка' : 'Стоп голосовой петли');
    sources.hidden = sectorStop.hidden && arrangementStop.hidden && loopStop.hidden;
  }

  sources.addEventListener('click', event => {
    const button = event.target.closest('[data-stop-source]');
    if (!button || button.disabled) return;
    window.mythTraceStage?.playback?.stop(button.dataset.stopSource);
    paintSources();
  }, {signal});

  function paintScore() {
    const onStage = entry?.dataset.hidden === 'true' && entry.dataset.sessionHome !== 'true';
    const score = onStage && transport && window.mythTraceStage?.readScore?.();
    scoreRow.hidden = !score;
    if (!score) return;
    text(scoreLabel, [score.title, score.bpm + ' BPM', score.tideRootName,
      score.voiceRoomDb ? 'Музыка −' + Math.abs(score.voiceRoomDb) + ' дБ' : '',
      score.radioRoomDb ? 'Радио −' + Math.abs(score.radioRoomDb) + ' дБ' : ''].filter(Boolean).join(' · '));
    text(scoreToggle, score.active ? 'Стоп музыки' : 'Пуск музыки');
    scoreToggle.setAttribute('aria-pressed', String(score.active));
    scoreToggle.disabled = transport.disabled;
    const reply = score.active && score.lastReply;
    let answer = '';
    if (score.active && score.trainWaiting) {
      answer = 'Пауза · жду движения или струны';
    } else if (reply) {
      const chord = [reply.note, reply.harmonyNote].filter(Boolean).join(' + ');
      const source = reply.sourceNotes?.join(' / ') || reply.sourceNote;
      answer = 'Ответ · ' + (source ? source + ' → ' : '') + chord;
    }
    text(scoreReply, answer);
  }

  scoreToggle.addEventListener('click', () => {
    transport?.click();
    paintScore();
  }, { signal });

  function paint() {
    const scene = readScene();
    const recording = readRecordingState();
    text(sceneNode, scene.label);
    const framePlaying = document.querySelector('[data-frame-strings]')?.getAttribute('aria-pressed') === 'true';
    const frameStatus = framePlaying && document.querySelector('[data-frame-strings-status]')?.textContent.trim();
    const signalText = stageStatus();
    const cameraCue = /hand tracking lost/i.test(signalText) && cameraMessages[window.mythTraceStage?.readCameraState?.().state];
    const cue = frameStatus || cameraCue || cueFor(scene.active, signalText);
    text(cueNode, frameStatus && /^[A-G][♭♯#b]?\d+ ·/.test(cue) ? 'Струна · ' + cue : cue);
    paintScore();
    paintSources();
    let label = recording.active === null ? 'ЗАПИСЬ: ?' : '○ БЕЗ ЗАПИСИ';
    if (recording.active) {
      label = '● ЗАПИСЬ · ' + recording.sources.map(source => recordingNames[source]).join(' + ');
    } else if (recording.voiceLoop?.phase === 'requesting') {
      label = 'ОЖИДАНИЕ МИКРОФОНА';
    } else if (recording.voiceLoop?.playing) {
      label = '▷ ГОЛОС ПО КРУГУ';
    }
    text(recordNode, label);
    recordNode.classList.toggle('rec', recording.active === true);
    text(clockNode, clock.format(new Date()));
  }

  function visibility() {
    clearInterval(tick);
    watch.updateVisibility();
    if (document.hidden) {
      walk.suspend();
      return;
    }
    walk.resume();
    paint();
    tick = setInterval(paint, CONFIG.refreshMs);
  }

  tap.addEventListener('click', () => {
    const time = performance.now();
    if (time - (taps.at(-1) || 0) > CONFIG.tapResetMs) taps = [];
    taps.push(time);
    taps = taps.slice(-CONFIG.maxTaps);
    const elapsed = time - taps[0];
    if (elapsed <= 0) {
      text(tap, 'Ещё раз');
    } else {
      tempo = Math.max(1, Math.round(60_000 * (taps.length - 1) / elapsed));
      writePreference(CONFIG.tempoStorageKey, String(tempo));
      text(tap, `${tempo} BPM`);
    }
  }, { signal });
  fold.addEventListener('click', () => {
    const mini = box.classList.toggle('mini');
    fold.setAttribute('aria-expanded', String(!mini));
    fold.setAttribute('aria-label', mini ? 'Развернуть Beacon' : 'Свернуть Beacon');
    text(fold, mini ? '+' : '−');
  }, { signal });
  for (const type of STAGE_EVENTS) host.addEventListener(type, event => {
    // After using the music transport the performer can still mute or open Capture by key.
    if (type.startsWith('key') && event.composedPath()[0] === scoreToggle && /^[a-z]$/i.test(event.key)) return;
    event.stopPropagation();
  }, { signal });
  document.addEventListener('visibilitychange', visibility, { signal });
  visibility();

  return {
    host,
    destroy() {
      lifecycle.abort();
      clearInterval(tick);
      watch.destroy();
      walk.destroy();
      host.remove();
    },
  };
}

function readPreference(key, storage = 'localStorage') {
  try {
    return window[storage].getItem(key);
  } catch {
    return null;
  }
}

function writePreference(key, value, storage = 'localStorage') {
  try {
    if (value === null) window[storage].removeItem(key);
    else window[storage].setItem(key, value);
  } catch {
    // Beacon still works when browser storage is unavailable.
  }
}

function bindSetup(toggle) {
  const query = new URL(location.href);
  const optedIn = query.searchParams.get('beacon') === '1';
  let enabled = optedIn || readPreference(CONFIG.storageKey) === '1';
  let instance;
  const observer = new MutationObserver(records => {
    const hostChanged = records.some(record => [...record.addedNodes, ...record.removedNodes]
      .some(node => node.id === CONFIG.hostId || node.id === CONFIG.routeId));
    if (hostChanged) reconcile();
  });

  function reconcile() {
    if (instance && (!enabled || !instance.host.isConnected)) {
      instance.destroy();
      instance = undefined;
    }
    const existing = document.getElementById(CONFIG.hostId) || document.getElementById(CONFIG.routeId);
    if (enabled && !existing) instance = mountBeacon();
    toggle.setAttribute('aria-pressed', String(enabled));
    toggle.title = existing && !instance
      ? 'An existing Beacon Live installation controls its own overlay'
      : 'Show Beacon Live in this browser';
  }

  function applyPreference() {
    observer.disconnect();
    reconcile();
    if (enabled) observer.observe(document.body, { childList: true });
  }

  toggle.addEventListener('click', () => {
    enabled = !enabled;
    writePreference(CONFIG.storageKey, enabled ? '1' : null);
    if (!enabled) {
      writePreference(CONFIG.walkStorageKey, null, 'sessionStorage');
      const url = new URL(location.href);
      if (url.searchParams.has('beacon')) {
        url.searchParams.delete('beacon');
        history.replaceState(history.state, '', url);
      }
    }
    applyPreference();
  });
  toggle.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
  });
  window.addEventListener('pagehide', () => {
    observer.disconnect();
    instance?.destroy();
    instance = undefined;
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) applyPreference();
  });
  if (optedIn) writePreference(CONFIG.storageKey, '1');
  applyPreference();
}

const toggle = document.querySelector('[data-beacon-companion-toggle]');
if (toggle) bindSetup(toggle);
