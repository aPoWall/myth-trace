// Echo Wall settings panel: camera choice and fine tuning on top of the scene templates.
// Opens with a bare Shift tap or Shift+C. The wall passes a section list; the panel only draws rows and routes keys.
// Row: { name, kind: 'range'|'select'|'toggle'|'meter', get(), set(v), min/max/step/fmt (range), options() (select),
//        template() → template value, reset() }. A row is "changed" when get() differs from template().
import { CONFIG } from './wall-config.js';

const P = CONFIG.panel;
const decimals = step => step >= 1 ? 0 : Math.min(4, Math.ceil(-Math.log10(step) - 1e-9));
export const fmtValue = (row, v) => row.fmt === 's' ? `${(v / 1000).toFixed(row.step >= 1000 ? 0 : 1)} s` : row.fmt === 'db' ? `${Math.round(v)} dB` : row.fmt === 'hz' ? `${Math.round(v)} Hz` : (+v).toFixed(decimals(row.step));
const same = (row, a, b) => row.kind === 'range' ? Math.abs(a - b) < row.step / 2 : a === b;

export function createPanel({ sections, actions, onToggle }) {
  const el = document.createElement('div');
  el.id = 'panel'; el.setAttribute('aria-hidden', 'true');
  document.body.appendChild(el);
  let open = false, sel = -1, rows = [], status = '', statusAt = 0, dragging = false;
  let shiftAt = 0, shiftClean = false;

  const changed = r => !!r.template && !same(r, r.get(), r.template());
  function build() {
    rows = [];
    const secs = sections();
    el.innerHTML = secs.map((s, si) => `
      <div class="p-sec" data-sec="${si}">
        <div class="p-head"><span>${s.title}</span>${s.info ? `<span class="p-info">${s.info()}</span>` : ''}</div>
        ${s.rows.map(r => { const i = rows.push({ ...r, sec: si }) - 1; return rowHtml(r, i); }).join('')}
      </div>`).join('') + `
      <div class="p-hint" id="p-hint"></div>
      <div class="p-foot">
        <button type="button" data-act="save">S save</button>
        <button type="button" data-act="reset">Z template</button>
        <button type="button" data-act="link">K link</button>
        <button type="button" data-act="close">Esc</button>
      </div>
      <div class="p-status" id="p-status"></div>
      <input class="p-link" id="p-link" readonly tabindex="-1" hidden>`;
    if (sel < 0) { const f = Math.max(0, secs.findIndex(x => x.focus)); sel = secs.slice(0, f).reduce((n, x) => n + x.rows.length, 0); }   // first open: the section marked focus
    sel = Math.min(sel, rows.length - 1);
    sync();
  }
  function rowHtml(r, i) {
    let control = '';
    if (r.kind === 'range') {
      const pos = r.template ? (r.template() - r.min) / (r.max - r.min) * 100 : -1;
      control = `<span class="p-range"><input type="range" tabindex="-1" min="${r.min}" max="${r.max}" step="${r.step}" data-i="${i}">` +
        (pos >= 0 ? `<i class="p-tmpl" style="left:${Math.max(0, Math.min(100, pos))}%"></i>` : '') + '</span>';
    } else if (r.kind === 'select') {
      control = `<select tabindex="-1" data-i="${i}">${r.options().map(o => `<option value="${o.value}">${o.label}</option>`).join('')}</select>`;
    } else if (r.kind === 'meter') {
      control = '<span class="p-meter"><i></i><b></b></span>';
    } else control = `<button type="button" class="p-toggle" tabindex="-1" data-i="${i}"></button>`;
    return `<div class="p-row" data-i="${i}"><span class="p-name">${r.name}</span>${control}<span class="p-val"></span><span class="p-mark" title="back to template"></span></div>`;
  }
  // values only: keeps a slider under the mouse alive while the wall changes underneath
  function sync() {
    if (!open) return;
    rows.forEach((r, i) => {
      const row = el.querySelector(`.p-row[data-i="${i}"]`); if (!row) return;
      const v = r.get(), ch = changed(r);
      row.classList.toggle('sel', i === sel); row.classList.toggle('changed', ch);
      if (r.kind === 'range') { const inp = row.querySelector('input'); if (!(dragging && document.activeElement === inp)) inp.value = v; row.querySelector('.p-val').textContent = fmtValue(r, v); }
      else if (r.kind === 'select') { const s = row.querySelector('select'); if (document.activeElement !== s) s.value = String(v); row.querySelector('.p-val').textContent = ''; }
      else if (r.kind === 'meter') {
        const m = row.querySelector('.p-meter'); m.querySelector('i').style.width = `${v.level * 100}%`; m.querySelector('b').style.left = `${v.mark * 100}%`;
        m.classList.toggle('open', !!v.open); row.querySelector('.p-val').textContent = v.bands.map(x => '▁▂▃▄▅▆▇█'[Math.min(7, x * 8 | 0)]).join('');
      }
      else { row.querySelector('.p-toggle').textContent = v ? 'yes' : 'no'; row.querySelector('.p-val').textContent = ''; }
      row.querySelector('.p-mark').textContent = ch ? '●' : '';
    });
    el.querySelectorAll('.p-info').forEach((n, k) => { const s = sections()[+n.closest('.p-sec').dataset.sec]; if (s?.info) n.textContent = s.info(); });
    const r = rows[sel], hint = el.querySelector('#p-hint');
    if (hint && r) hint.textContent = r.kind === 'range'
      ? `${r.name} · template ${r.template ? fmtValue(r, r.template()) : '–'} · ←→ step · ⇧←→ ×${P.coarse} · Del template`
      : r.kind === 'meter' ? 'level · bar = input, tick = noise gate, bars = bass, low mid, mid, high'
      : `${r.name} · ←→ choose${r.template ? ' · Del default' : ''}`;
    const st = el.querySelector('#p-status');
    if (st) st.textContent = performance.now() - statusAt < 4000 && status ? status : actions.status();
  }
  function say(text) { status = text; statusAt = performance.now(); sync(); }
  function show(v) {
    open = v; el.classList.toggle('open', open); el.setAttribute('aria-hidden', String(!open));
    document.body.classList.toggle('tuning', open);
    if (open) build(); onToggle?.(open);
  }
  function step(dir, coarse) {
    const r = rows[sel]; if (!r) return;
    if (r.kind === 'meter') return;
    if (r.kind === 'range') {
      const n = Math.round((r.get() - r.min) / r.step) + dir * (coarse ? P.coarse : 1);
      r.set(Math.max(r.min, Math.min(r.max, +(r.min + n * r.step).toFixed(6))));
    } else if (r.kind === 'select') {
      const opts = r.options(); if (!opts.length) return;
      const i = opts.findIndex(o => String(o.value) === String(r.get()));
      r.set(opts[(i + dir + opts.length) % opts.length].value);
    } else r.set(!r.get());
    sync();
  }
  function act(name) {
    if (name === 'close') return show(false);
    if (name === 'save') say(actions.save());
    if (name === 'reset') { const r = rows[sel]; say(actions.reset(r ? r.sec : 1)); build(); }
    if (name === 'link') {
      const url = actions.link(), inp = el.querySelector('#p-link');
      inp.hidden = false; inp.value = url; inp.select();
      navigator.clipboard?.writeText(url).then(() => say('link copied'), () => say('link below, copy it by hand'));
    }
  }

  el.addEventListener('input', e => {
    const i = +e.target.dataset.i; if (Number.isNaN(i)) return;
    sel = i; dragging = true; rows[i].set(rows[i].kind === 'range' ? +e.target.value : e.target.value); sync();
  });
  el.addEventListener('change', e => { dragging = false; if (e.target.matches('input[type=range], select')) e.target.blur(); sync(); });
  el.addEventListener('click', e => {
    const b = e.target.closest('button'), row = e.target.closest('.p-row');
    if (row) sel = +row.dataset.i;
    if (e.target.classList.contains('p-mark') && rows[sel]?.reset) { rows[sel].reset(); build(); return; }
    if (b?.dataset.act) { act(b.dataset.act); return; }
    if (b?.classList.contains('p-toggle')) { step(1); b.blur(); return; }
    sync();
  });
  el.addEventListener('pointerdown', e => e.stopPropagation());
  el.addEventListener('dblclick', e => e.stopPropagation());

  // Returns true when the key belongs to the panel. Called first by the wall's keydown.
  function onKey(e) {
    if (e.key === 'Shift') { if (!e.repeat) { shiftAt = e.timeStamp; shiftClean = true; } return true; }   // event time: a busy frame does not stretch the tap
    shiftClean = false;
    if (e.shiftKey && e.code === 'KeyC') { show(!open); return true; }
    if (!open) return false;
    if (e.target.closest?.('#panel') && e.target.matches('select') && !e.code.startsWith('Arrow')) return true;
    const c = e.code;
    const move = d => { do sel = (sel + d + rows.length) % rows.length; while (rows[sel].kind === 'meter'); sync(); scrollSel(); };
    if (c === 'Escape') show(false);
    else if (c === 'ArrowDown') move(1);
    else if (c === 'ArrowUp') move(-1);
    else if (c === 'ArrowRight' || c === 'ArrowLeft') step(c === 'ArrowRight' ? 1 : -1, e.shiftKey);
    else if (c === 'Backspace' || c === 'Delete') { rows[sel]?.reset?.(); build(); }
    else if (c === 'KeyS') act('save');
    else if (c === 'KeyZ') act('reset');
    else if (c === 'KeyK') act('link');
    else return false;
    return true;
  }
  function onKeyUp(e) {
    if (e.key === 'Shift' && shiftClean && e.timeStamp - shiftAt < P.tapMs) show(!open);
    if (e.key === 'Shift') shiftClean = false;
  }
  function scrollSel() { el.querySelector('.p-row.sel')?.scrollIntoView({ block: 'nearest' }); }
  addEventListener('blur', () => { shiftClean = false; });
  setInterval(sync, 250);
  return { onKey, onKeyUp, show, rebuild: () => open && build(), get open() { return open; }, el };
}
