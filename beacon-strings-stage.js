import { performerActive } from './performer-source.js';
import {createBeaconStringsField} from './beacon-strings-field.js';
import {createBeaconStringsAudio} from './beacon-strings-audio.js';

const storageKey = 'mythtrace.beacon-strings.v1';
const voices = ['hands', 'air', 'particles'];
const noteNames = ['C','C♯','D','E♭','E','F','F♯','G','A♭','A','B♭','B'];

export function createBeaconStringsStage({panel, canvas, stage, session, config, read, write, onNote, onSound = () => {}, levelFor}) {
  const viewButtons = [...panel.querySelectorAll('[data-beacon-view]')];
  const voiceButtons = [...panel.querySelectorAll('[data-beacon-layer]')];
  const drawButton = panel.querySelector('[data-beacon-draw]');
  const undo = panel.querySelector('[data-beacon-undo]');
  const redo = panel.querySelector('[data-beacon-redo]');
  const source = panel.querySelector('[data-beacon-source]');
  const note = panel.querySelector('[data-beacon-note]');
  const context = canvas.getContext('2d');
  let saved;
  try { saved = JSON.parse(read(storageKey)); } catch {}
  let strings = saved?.view !== 'scan';
  const mix = Object.fromEntries(voices.map(key => [key, saved?.mix?.[key] !== false]));
  let active = false;
  let visible = false;
  let playable = false;
  let silenced = false;
  let pointerId = null;
  let restoring = true;
  let previousInput = '';
  let drawing = false;
  const audio = createBeaconStringsAudio({session, config, getMix() {
    if (!playable || silenced) return {};
    return Object.fromEntries(voices.map(key => [key, mix[key] ? levelFor(key) : 0]));
  }});
  const field = createBeaconStringsField({
    onPluck(hit) {
      if (!playable) return;
      const pitch = Math.round(hit.midi);
      const pitchName = noteNames[(pitch % 12 + 12) % 12] + (Math.floor(pitch / 12) - 1);
      const wire = hit.id.toUpperCase().replace(':', '–');
      note.value = pitchName + ' · ' + wire;
      onNote(hit, pitchName);
      void audio.pluck(hit).then(played => {
        if (played && playable && !silenced) onSound(hit, pitchName, { x: hit.x, y: hit.y });
      });
    },
    onChange() {
      if (!restoring) { save(); refresh(); }
    },
  });
  if (saved?.field) field.restore(saved.field);
  restoring = false;

  function save() {
    write(storageKey, JSON.stringify({view: strings ? 'strings' : 'scan', mix, field: field.serialize()}));
  }

  function refresh() {
    for (const button of viewButtons) button.setAttribute('aria-pressed', String(strings === (button.dataset.beaconView === 'strings')));
    for (const button of voiceButtons) button.setAttribute('aria-pressed', String(!silenced && mix[button.dataset.beaconLayer]));
    const state = field.getState();
    undo.disabled = !strings || !state.canUndo;
    redo.disabled = !strings || !state.canRedo;
    panel.querySelector('[data-beacon-strings-mix]').hidden = !strings;
    stage.dataset.beaconStrings = String(active && strings);
  }

  function cancelInput() {
    const id = pointerId;
    pointerId = null;
    if (id !== null && stage.hasPointerCapture?.(id)) stage.releasePointerCapture(id);
    field.resetInput();
    audio.stop();
  }

  function suspend() {
    playable = false;
    previousInput = '';
    cancelInput();
  }

  function setActive(value) {
    if (active === value) return;
    active = value;
    if (!active) suspend();
    note.value = '';
    refresh();
  }

  for (const button of viewButtons) button.onclick = () => {
    const next = button.dataset.beaconView === 'strings';
    if (strings === next) return;
    suspend();
    strings = next;
    refresh();
    save();
  };
  for (const button of voiceButtons) button.onclick = () => {
    const layer = button.dataset.beaconLayer;
    if (silenced) {
      for (const key of voices) mix[key] = key === layer;
      silenced = false;
    } else mix[layer] = !mix[layer];
    if (!mix[layer]) audio.stopLayer(layer);
    if (mix[layer]) void session.getOutputDestination().catch(() => { note.value = 'Audio unavailable'; });
    refresh();
    save();
  };
  drawButton.onclick = () => {
    cancelInput();
    drawing = !drawing;
    field.setTool(drawing ? 'draw' : 'play');
    drawButton.setAttribute('aria-pressed', String(drawing));
    drawButton.textContent = drawing ? 'Finish drawing' : 'Draw wire';
    if (drawing) note.value = 'Drag between two points';
    else note.value = '';
  };
  undo.onclick = () => { cancelInput(); field.undo(); };
  redo.onclick = () => { cancelInput(); field.redo(); };

  function update(tracking, show, allowInput, time) {
    visible = active && strings && show;
    const next = visible && allowInput && !document.hidden;
    if (playable !== next && !next) suspend();
    playable = next;
    if (!playable) return;
    const performer = performerActive(tracking);
    const sourceName = tracking.performerSource === 'clip' ? 'Video' : 'Camera';
    const hands = performer ? tracking.hands : [];
    field.updateHands(hands, time);
    const count = hands.filter(hand => !hand.stale).length;
    const text = count ? 'Tracking · ' + count + (count === 1 ? ' hand' : ' hands')
      : performer ? sourceName + ' · waiting for hands · pointer ready' : 'Pointer · camera off';
    if (previousInput !== text) { source.value = text; previousInput = text; }
  }

  function pointer(phase, event, position) {
    if (phase === 'cancel') {
      if (event.pointerId !== pointerId) return false;
      pointerId = null;
      field.pointerCancel(event.pointerId);
      return true;
    }
    if (!playable || !event.isPrimary) return false;
    const point = {id:event.pointerId, x:position.x, y:position.y};
    if (phase === 'down') {
      if (!field.pointerDown(point, event.timeStamp)) return false;
      pointerId = event.pointerId;
      stage.setPointerCapture(pointerId);
    } else {
      if (event.pointerId !== pointerId) return false;
      if (phase === 'move') field.pointerMove(point,event.timeStamp);
      if (phase === 'up') {
        pointerId = null;
        field.pointerUp(point,event.timeStamp);
      }
    }
    return true;
  }

  function panic() {
    silenced = true;
    note.value = 'Muted';
    cancelInput();
    refresh();
  }

  document.addEventListener('visibilitychange', () => { if (document.hidden && active) suspend(); });
  stage.addEventListener('lostpointercapture', event => pointer('cancel', event));
  refresh();
  return {
    setActive, update, pointer, panic,
    releaseHands: time => field.updateHands([], time),
    resize: (width,height) => field.resize(width,height),
    draw: time => { if (visible && active && strings) field.draw(context,time); },
    resumeSound() { silenced = false; refresh(); },
    get playable() { return playable; },
    get canAccompany() { return playable && !drawing && !silenced && voices.some(key => mix[key] && levelFor(key) > 0); },
  };
}
