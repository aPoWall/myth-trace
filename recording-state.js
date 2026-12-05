// Read-only transport state, including stages kept open across a release.
export function readRecordingState() {
  const sources = [];
  const video = document.querySelector('#capture-console')?.dataset.recording;
  const loop = document.querySelector('#voice-looper');
  const phase = loop?.dataset.phase;
  const voiceLoop = phase ? {
    phase,
    playing: loop.dataset.playing === 'true',
    layers: Number(loop.dataset.layers) || 0,
  } : null;
  if (video === 'true') sources.push('video');
  if (phase === 'recording') sources.push('voice-loop');
  if (document.querySelector('#sampler[data-recording="true"]')) sources.push('sampler');
  if (document.querySelector('#voice-game[data-recording="true"]')) sources.push('voice-game');
  if (document.querySelector('[data-score-record][data-recording="true"]')) sources.push('score');
  if (document.querySelector('[data-geometry-record][aria-pressed="true"]')) sources.push('geometry');
  const ready = video === 'true' || video === 'false' || Boolean(phase);
  const active = ready || sources.length ? sources.length > 0 : null;
  return { active, sources, voiceLoop };
}
