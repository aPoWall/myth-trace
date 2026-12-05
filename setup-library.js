import { downloadGeometryPreset, readGeometryPresetFile } from './geometry-preset.js';

const SETUP_PREFIX = 'mythtrace.setup.';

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

export function bindSetupLibrary({ panel, storage, exportPreset, applyPreset }) {
  if (!panel) return;
  const form = panel.querySelector('form');
  const nameInput = panel.querySelector('[data-setup-name]');
  const save = panel.querySelector('[data-setup-save]');
  const list = panel.querySelector('[data-setup-list]');
  const recall = panel.querySelector('[data-setup-recall]');
  const exportFile = panel.querySelector('[data-setup-export]');
  const importFile = panel.querySelector('[data-setup-import]');
  const fileInput = panel.querySelector('[data-setup-file]');
  const status = panel.querySelector('[data-setup-status]');
  const limit = nameInput.maxLength;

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
    const emptyLabel = library ? 'No saved setups' : 'Saved setups unavailable';
    const placeholder = new Option(setups.length ? 'Choose a saved setup' : emptyLabel, '');
    list.replaceChildren(placeholder);
    const occurrences = new Map();
    for (const { key, name } of setups) {
      const canonicalName = name.toLowerCase();
      const rank = (occurrences.get(canonicalName) || 0) + 1;
      occurrences.set(canonicalName, rank);
      list.add(new Option(rank === 1 ? name : `${name} (${rank})`, key));
    }
    list.value = setups.some(setup => setup.key === selectedKey) ? selectedKey : '';
    list.disabled = !setups.length;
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
      storage.setItem(key, JSON.stringify({ name, preset: exportPreset() }));
      refresh(key);
      setStatus(`Saved “${name}” in this browser.`);
    } catch {
      setStatus('Could not save this setup. Check browser storage or export JSON.');
    }
  });

  list.addEventListener('change', () => { recall.disabled = !list.value; });
  recall.addEventListener('click', () => {
    try {
      const setup = readSetup(storage, list.value, limit);
      if (!setup) throw new Error('Setup unavailable');
      applyPreset(setup.preset);
      nameInput.value = setup.name;
      setStatus(`Recalled “${setup.name}”.`);
    } catch {
      refresh();
      setStatus('Could not recall this setup. Choose an available setup or import JSON.');
    }
  });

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
    if (event.storageArea === storage && (event.key === null || event.key.startsWith(SETUP_PREFIX))) refresh();
  });
  refresh();
}
