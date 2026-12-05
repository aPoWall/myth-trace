import { readRecordingState } from './recording-state.js';

// The local browser agent reads this page and proposes a single, reviewable geometry change.
export function bindStageLink(panel, read, applyStrength, readScore, readSectorSamples, playback) {
  const who = panel.querySelector('output'), apply = panel.querySelector('[data-link-apply]');
  const dismiss = panel.querySelector('[data-link-dismiss]');
  let proposal = null;
  function clear() { proposal = null; apply.hidden = dismiss.hidden = true; }
  function observe(agent) {
    if (!['Aside', 'Codex', 'Beacon'].includes(agent)) throw Error('Unknown stage observer');
    const observed = new Date();
    const state = read();
    who.textContent = agent + ' read ' + state.scene + ' · ' + observed.toLocaleTimeString('en-GB');
    panel.hidden = false;
    return {...state, recording:readRecordingState(), observedAt:observed.toISOString()};
  }
  function suggestStrength(agent, scene, strength) {
    const state = observe(agent);
    if (scene !== state.scene || state.takeBusy || !Number.isFinite(strength) || strength < 0 || strength > 1) return false;
    proposal = {scene, strength, previous:state.strength};
    apply.textContent = 'Apply geometry ' + Math.round(strength * 100) + '%';
    apply.hidden = dismiss.hidden = false;
    return true;
  }
  apply.onclick = () => {
    if (!proposal) return;
    const state = read();
    if (state.takeBusy) { who.textContent = 'Finish the take to apply'; return; }
    if (state.scene !== proposal.scene || state.strength !== proposal.previous) {
      clear(); who.textContent = 'Stage changed · request a fresh suggestion'; return;
    }
    const {strength} = proposal;
    clear(); applyStrength(strength);
    who.textContent = 'Applied geometry ' + Math.round(strength * 100) + '%';
  };
  dismiss.onclick = () => {clear(); panel.hidden = true;};
  panel.querySelector('[data-link-hide]').onclick = () => {clear(); panel.hidden = true;};
  return Object.freeze({observe, suggestStrength, readScore, readSectorSamples, playback, readRecording:readRecordingState});
}
