import { normalizeGeometry, normalizeShadow } from './geometry-mix.js?v=film-performer-20261205.1';
import { CONFIG } from './config.js';
import { ORCHESTRA_KEYS } from './particles-orchestra.js';

import { pigmentFilm } from './frame-capture.js?v=pigment-freeze-20261205.1';

function readFilmBox(value) {
  const { x, y, w, h } = value ?? {};
  if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 ||
      x + w > 1 + Number.EPSILON || y + h > 1 + Number.EPSILON) throw new Error('Invalid film frame');
  return { x, y, w, h };
}

function readRehearsal(cue, preset) {
  if (!cue || !Object.hasOwn(cue, 'rehearsal')) return null;
  const r = cue.rehearsal;
  if (r?.scene !== 'pigment' || !['close', 'full'].includes(r.view) ||
      typeof r.sound !== 'boolean' || typeof r.strings !== 'boolean' ||
      typeof r.key !== 'string' || !Object.hasOwn(ORCHESTRA_KEYS, r.key) ||
      (r.sound && !preset.beaconScore) || (r.strings && !preset.frameStrings)) {
    throw new Error('Invalid Pigment rehearsal');
  }
  const rehearsal = { scene: r.scene, view: r.view, sound: r.sound, strings: r.strings, key: r.key };
  if (Object.hasOwn(r, 'frame')) {
    rehearsal.frame = readFilmBox(r.frame);
  }
  if (Object.hasOwn(r, 'freeze')) {
    const index = r.freeze?.index;
    if (!rehearsal.frame || !Number.isInteger(index) || index < 0 || index >= pigmentFilm.frames) {
      throw new Error('Invalid film frame index');
    }
    rehearsal.freeze = { index, box: readFilmBox(r.freeze.box) };
  }
  if (Object.hasOwn(r, 'support')) {
    if (!rehearsal.frame || typeof r.support !== 'boolean') throw new Error('Invalid film frame support');
    rehearsal.support = r.support;
  }
  if (Object.hasOwn(r, 'frameLabels')) {
    if (!rehearsal.frame || typeof r.frameLabels !== 'boolean') throw new Error('Invalid film frame labels');
    rehearsal.frameLabels = r.frameLabels;
  }
  if (Object.hasOwn(r, 'frameStyle')) {
    if (!rehearsal.frame || typeof r.frameStyle !== 'string' || !Object.hasOwn(CONFIG.performancePresets.frame, r.frameStyle)) {
      throw new Error('Invalid film frame style');
    }
    rehearsal.frameStyle = r.frameStyle;
  }
  return rehearsal;
}

export function downloadGeometryPreset(preset, filename = 'mythtrace-geometry.json') {
  const blob = new Blob([JSON.stringify(preset, null, 2)], { type:'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

export async function readGeometryPresetFile(file) {
  if (file.size > 16384) throw new Error('Setup file exceeds 16 KB');
  return JSON.parse(await file.text());
}

export function createGeometryPresets(read, apply, beacon, frameStrings, clips) {
  function exportPreset() {
    const filmCue = clips?.exportCue();
    return {
      ...(filmCue ? { filmCue } : {}),
      format:'mythtrace-geometry', version:1,
      ...normalizeGeometry(read()),
      frameStrings: frameStrings.exportLayout(),
      beaconScore:{ version:1, ...beacon.preferences() },
    };
  }
  function applyPreset(preset) {
    if (preset?.format !== 'mythtrace-geometry' || preset.version !== 1 ||
        !preset.layers || typeof preset.layers !== 'object' || Array.isArray(preset.layers) ||
        (preset.shadow != null && !normalizeShadow(preset.shadow))) {
      throw new Error('Invalid Myth Trace geometry');
    }
    const cue = preset.filmCue;
    if (cue != null && (cue.source !== 'dance-4882' || !Number.isFinite(cue.start) ||
        !Number.isFinite(cue.end) || cue.start < 0 || cue.end > 38.917 || cue.end - cue.start < .2 ||
        typeof cue.performer !== 'boolean')) throw new Error('Invalid dance film phrase');
    const rehearsal = readRehearsal(cue, preset);
    const geometry = normalizeGeometry(preset);
    const applyStrings = Object.hasOwn(preset, 'frameStrings')
      ? frameStrings.prepareLayout(preset.frameStrings) : null;
    if (Object.hasOwn(preset, 'beaconScore')) beacon.restorePreferences(preset.beaconScore);
    apply(geometry);
    applyStrings?.();
    clips?.recallCue(cue ? { source: cue.source, start: cue.start, end: cue.end, performer: cue.performer, ...(rehearsal ? { rehearsal } : {}) } : null);
    return geometry;
  }
  return { exportPreset, applyPreset };
}
