import { downloadGeometryPreset, readGeometryPresetFile } from './geometry-preset.js?v=pigment-freeze-20261205.1';

const RECENT_KEY = 'mythtrace.recentSetup';
const SETUP_PREFIX = 'mythtrace.setup.';
export const quietCarriage = {
  key: 'builtin:quiet-carriage',
  name: 'Quiet carriage',
  hint: 'Play A–N1 for F3. Beacon echoes two plucks over a slow train pulse.',
  preset: {
    format: 'mythtrace-geometry', version: 1,
    layers: { trail: .38, lattice: .28 }, strength: .42, palette: 'frost', harmony: 'fifths',
    beaconScore: {
      version: 1, template: 'train', bpm: 58, level: 28, travel: 6, restBeats: 1,
      geometryMode: 'frost', followStrings: true, stringReply: 'pair', mouthVoice: false,
    },
    frameStrings: {
      version: 2,
      nodes: [
        { id: 'a', x: .23, y: .25 }, { id: 'b', x: .72, y: .28 },
        { id: 'c', x: .47, y: .44 }, { id: 'd', x: .31, y: .68 },
        { id: 'e', x: .72, y: .66 }, { id: 'n1', x: .10, y: .88 },
      ],
      edges: [['a','b'], ['a','c'], ['a','d'], ['b','c'], ['b','e'], ['c','d'], ['c','e'], ['d','e'], ['a','n1']],
    },
  },
};

const quietReturn = {
  key: 'builtin:quiet-return',
  name: 'Quiet return',
  hint: 'Drag outside the string frame or move your body up and down for a soft chord. Repeat two strings in rhythm for one bass note.',
  preset: {
    ...quietCarriage.preset,
    beaconScore: { ...quietCarriage.preset.beaconScore, template: 'tide', tideRoot: 51, bpm: 52, travel: 12, stringReply: 'anchor' },
  },
};
const requestStop = {
  key: 'builtin:request-stop',
  name: 'Request stop',
  hint: 'Move to start the train. Leave the frame for a break. Return and move again, or pluck a string to bring the pulse back.',
  preset: {
    ...quietCarriage.preset,
    beaconScore: { ...quietCarriage.preset.beaconScore, trainRest: 'wait', stringReply: 'last' },
  },
};
export const dancePhrase = {
  key: 'builtin:dance-phrase',
  name: 'Dance phrase',
  hint: 'Play a six-and-a-half-second movement from DSCF4882. Set A and B in Stage video to shape your own phrase.',
  preset: {
    ...quietCarriage.preset,
    filmCue: { source: 'dance-4882', start: 7.40, end: 13.90, performer: true },
    beaconScore: { ...quietCarriage.preset.beaconScore, template: 'tide', tideRoot: 50, bpm: 52,
      level: 24, stringReply: 'last' },
  },
};
const projectionStop = {
  key: 'builtin:projection-stop',
  name: 'Projection stop',
  hint: 'Your body leads the train. Play the strings with your hands. Two held beats let the pulse fade.',
  preset: {
    ...dancePhrase.preset,
    filmCue: { ...dancePhrase.preset.filmCue, start: 28.80, end: 38.40 },
    palette: 'ember', harmony: 'octaves',
    beaconScore: { ...requestStop.preset.beaconScore, bpm: 64, level: 26, travel: 4,
      geometryMode: 'live', trainRest: 'still', trainLead: 'body' },
  },
};
const pigmentDuet = {
  key: 'builtin:pigment-duet',
  name: 'Pigment duet',
  hint: 'Follow the dancer’s hand. A pinch brings out copper and a low note. An open palm answers in blue.',
  preset: {
    format: 'mythtrace-geometry', version: 1,
    layers: {}, study: 'pigment-relief', auto: false, palette: 'frost', strength: .93, attack: .21, reliefDepth: .72,
    filmCue: { source: 'dance-4882', start: 29.5, end: 32, performer: true,
      rehearsal: { scene: 'pigment', view: 'close', sound: true, strings: false, key: 'am' } },
    beaconScore: { version: 1, template: 'pigment', bpm: 54, level: 26, travel: 6,
      geometryMode: 'live', followStrings: false, mouthVoice: false },
  },
};
const pigmentStrings = {
  key: 'builtin:pigment-strings',
  name: 'Pigment strings',
  hint: 'Brush the wires across the middle of the film. The dancer plays in C minor over a soft C and G. Mute ensemble keeps the film rolling.',
  preset: {
    ...pigmentDuet.preset,
    filmCue: { ...pigmentDuet.preset.filmCue, rehearsal: {
      ...pigmentDuet.preset.filmCue.rehearsal, view: 'full', key: 'cm', strings: true, support: true,
      frame: { x: .28, y: .23, w: .42, h: .54 }, frameStyle: 'crop',
    } },
    frameStrings: quietCarriage.preset.frameStrings,
  },
};
const heldPigment = {
  key: 'builtin:held-pigment',
  name: 'Held pigment',
  hint: 'Play across the still while the dancer moves behind it. Freeze / live releases the image.',
  preset: {
    ...pigmentStrings.preset,
    filmCue: { ...pigmentStrings.preset.filmCue, rehearsal: {
      ...pigmentStrings.preset.filmCue.rehearsal, frameLabels: false,
      freeze: { index: 738, box: { ...pigmentStrings.preset.filmCue.rehearsal.frame } },
    } },
    beaconScore: { ...pigmentStrings.preset.beaconScore, level: 18 },
  },
};
const pigmentAnswer = {
  key: 'builtin:pigment-answer',
  name: 'Pigment answer',
  hint: 'Watch the pinch and open palm. Beacon answers with a single soft C after the hand releases.',
  preset: {
    ...heldPigment.preset,
    filmCue: { ...heldPigment.preset.filmCue, rehearsal: {
      ...heldPigment.preset.filmCue.rehearsal, strings: false, support: false,
    } },
    beaconScore: { ...heldPigment.preset.beaconScore, pigmentReply: 'phrase', level: 26 },
  },
};
const templates = new Map([quietCarriage, quietReturn, requestStop, dancePhrase, projectionStop, pigmentDuet, pigmentStrings, heldPigment, pigmentAnswer].map(setup => [setup.key, setup]));

export function findSetupTemplate(name) {
  return templates.get('builtin:' + name);
}

function setupName(value, limit) {
  const name = typeof value === 'string' ? value.trim().normalize('NFC') : '';
  return name.length <= limit ? name : '';
}

function readSetup(storage, key, limit) {
  const value = JSON.parse(storage.getItem(key));
  const name = setupName(value?.name, limit);
  const preset = value?.preset;
  if (!name || !preset || typeof preset !== 'object' || Array.isArray(preset)) return null;
  return { key, name, preset };
}

function readLibrary(storage, limit) {
  if (!storage) throw new Error('Browser storage is unavailable');
  const setups = [];
  let unreadable = 0;
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (!key?.startsWith(SETUP_PREFIX)) continue;
    try {
      const setup = readSetup(storage, key, limit);
      if (setup) setups.push(setup);
      else unreadable += 1;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      unreadable += 1;
    }
  }
  setups.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  return { setups, unreadable };
}

function setupFilename(name) {
  const fileLabel = name.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').replace(/[ .]+$/u, '');
  return `MythTrace – ${fileLabel || 'setup'}.json`;
}

export function bindSetupLibrary({ panel, homeLibrary, storage, exportPreset, applyPreset, playSetup }) {
  if (!panel) return;
  const form = panel.querySelector('form');
  const nameInput = panel.querySelector('[data-setup-name]');
  const save = panel.querySelector('[data-setup-save]');
  const list = panel.querySelector('[data-setup-list]');
  const recall = panel.querySelector('[data-setup-recall]');
  const openFrame = panel.querySelector('[data-setup-frame]');
  const exportFile = panel.querySelector('[data-setup-export]');
  const importFile = panel.querySelector('[data-setup-import]');
  const fileInput = panel.querySelector('[data-setup-file]');
  const status = panel.querySelector('[data-setup-status]');
  const limit = nameInput.maxLength;
  const recentButton = homeLibrary.cloneNode(true);
  recentButton.dataset.homeTool = 'saved-score';
  let recentKey = null;

  function showRecent(setup) {
    recentKey = setup?.key ?? null;
    if (!setup) { recentButton.remove(); return; }
    recentButton.querySelector('b').textContent = 'Play ' + setup.name;
    const bpm = setup.preset?.beaconScore?.bpm;
    recentButton.querySelector('span').textContent = Number.isInteger(bpm)
      ? bpm + ' BPM · Saved in this browser.' : 'Saved in this browser.';
    if (!recentButton.isConnected) homeLibrary.before(recentButton);
  }

  function remember(setup) {
    if (templates.has(setup.key)) return;
    try { storage.setItem(RECENT_KEY, setup.key); } catch {}
    showRecent(setup);
  }

  function setStatus(message) {
    status.textContent = message;
  }

  function refresh(selectedKey = list.value) {
    let library;
    try {
      library = readLibrary(storage, limit);
    } catch {
      setStatus('Browser storage is unavailable. You can still import or export JSON.');
    }
    save.disabled = !library;
    const { setups, unreadable } = library || { setups: [], unreadable: 0 };
    let preferred;
    try { preferred = storage?.getItem(RECENT_KEY); } catch {}
    showRecent(setups.find(setup => setup.key === preferred) ?? setups[0]);
    list.replaceChildren(...Array.from(templates.values(), setup =>
      new Option(setup.name + ' · ' + setup.preset.beaconScore.bpm + ' BPM · template', setup.key)));
    const occurrences = new Map();
    for (const { key, name } of setups) {
      const canonicalName = name.toLowerCase();
      const rank = (occurrences.get(canonicalName) || 0) + 1;
      occurrences.set(canonicalName, rank);
      list.add(new Option(rank === 1 ? name : `${name} (${rank})`, key));
    }
    list.value = templates.has(selectedKey) || setups.some(setup => setup.key === selectedKey)
      ? selectedKey : quietCarriage.key;
    list.disabled = false;
    recall.disabled = !list.value;
    if (unreadable) setStatus(`Skipped ${unreadable} unreadable saved ${unreadable === 1 ? 'setup' : 'setups'}.`);
  }

  function requireName() {
    const name = setupName(nameInput.value, limit);
    if (!name) {
      setStatus(`Enter a setup name (up to ${limit} characters).`);
      nameInput.focus();
    }
    return name;
  }

  panel.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    if (event.code === 'KeyX' && event.target !== nameInput) return;
    if (event.key === 'Escape' && panel.open) {
      event.preventDefault();
      panel.open = false;
      panel.querySelector('summary').focus();
    }
    event.stopPropagation();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const name = requireName();
    if (!name) return;
    try {
      const { setups } = readLibrary(storage, limit);
      if (setups.some(setup => setup.name.toLowerCase() === name.toLowerCase())) {
        setStatus(`“${name}” already exists. Enter a different name to save a new setup.`);
        return;
      }
      // Per-save keys keep both snapshots when tabs attempt to save the same name concurrently.
      const id = crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
      const key = SETUP_PREFIX + id;
      const setup = { name, preset: exportPreset() };
      storage.setItem(key, JSON.stringify(setup));
      refresh(key);
      remember({ key, ...setup });
      setStatus(`Saved “${name}” in this browser.`);
    } catch {
      setStatus('Could not save this setup. Check browser storage or export JSON.');
    }
  });

  list.addEventListener('change', () => {
    recall.disabled = !list.value;
    setStatus(templates.get(list.value)?.hint ?? '');
  });
  function useSetup(key, play) {
    try {
      const setup = templates.get(key) ?? readSetup(storage, key, limit);
      if (!setup) throw new Error('Setup unavailable');
      if (play) playSetup(setup.preset);
      else applyPreset(setup.preset);
      remember(setup);
      openFrame.hidden = !setup.preset.frameStrings;
      nameInput.value = setup.name;
      if (play) { setStatus(`Opened “${setup.name}” on stage.`); return; }
      setStatus(`Recalled “${setup.name}”.` + (setup.hint ? ' ' + setup.hint : ''));
    } catch {
      refresh();
      setStatus('Could not recall this setup. Choose an available setup or import JSON.');
    }
  }
  recall.addEventListener('click', () => useSetup(list.value, false));
  panel.querySelector('[data-setup-play]').addEventListener('click', () => useSetup(list.value, true));

  exportFile.addEventListener('click', () => {
    const name = requireName();
    if (!name) return;
    try {
      const filename = setupFilename(name);
      downloadGeometryPreset({ ...exportPreset(), name }, filename);
      setStatus(`Download requested for “${name}”.`);
    } catch {
      setStatus('Could not export this setup.');
    }
  });

  importFile.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    if (!file) return;
    fileInput.value = '';
    importFile.disabled = true;
    setStatus('Reading setup JSON…');
    try {
      const preset = await readGeometryPresetFile(file);
      applyPreset(preset);
      openFrame.hidden = !preset.frameStrings;
      const name = setupName(preset?.name, limit);
      if (name) nameInput.value = name;
      setStatus(`Imported “${name || file.name}” into the current setup. Use Save new to keep a copy.`);
    } catch (error) {
      setStatus(`Could not import setup. ${error.message || 'Invalid JSON'}.`);
    } finally {
      importFile.disabled = false;
    }
  });

  window.addEventListener('storage', event => {
    if (event.storageArea === storage && (event.key === null || event.key === RECENT_KEY || event.key.startsWith(SETUP_PREFIX))) refresh();
  });
  const route = new URLSearchParams(location.search);
  refresh(route.get('panel') === 'setups' ? 'builtin:' + route.get('template') : undefined);
  if (!status.textContent && templates.has(list.value)) setStatus(templates.get(list.value).hint);
  return { playRecent() { if (recentKey) useSetup(recentKey, true); } };
}
