import { bindMediaRange } from './media-range.js?v=pigment-chapters-20261205.1';

export function bindFilmChapters(panel, video) {
  const chapters = [...panel.querySelectorAll('[data-film-chapter]')];
  const sound = panel.querySelector('[data-film-sound]');
  let selectedChapter = null;
  let range = null;
  let pendingSeek = null;
  const syncClock = bindMediaRange(video, () => range);

  function select(button) {
    selectedChapter = button.dataset.filmChapter;
    for (const chapter of chapters) chapter.setAttribute('aria-pressed', String(chapter === button));
    range = button.dataset.start === undefined ? null
      : { start: Number(button.dataset.start), end: Number(button.dataset.end) };
    syncClock();
  }
  function seekWhenReady() {
    if (pendingSeek === null || !video.readyState || panel.hidden) return;
    const target = pendingSeek;
    pendingSeek = null;
    video.currentTime = target;
    syncClock();
  }
  for (const chapter of chapters) chapter.addEventListener('click', () => {
    select(chapter);
    pendingSeek = range?.start ?? 0;
    seekWhenReady();
    void video.play().catch(() => {});
  });
  video.addEventListener('loadedmetadata', seekWhenReady);
  video.addEventListener('seeking', () => {
    if (range && pendingSeek === null && (video.currentTime < range.start - .05 || video.currentTime >= range.end)) {
      select(chapters[0]);
    }
  });
  function renderSound() {
    sound.setAttribute('aria-pressed', String(!video.muted && video.volume > 0));
  }
  sound.addEventListener('click', () => {
    const enable = video.muted || video.volume === 0;
    if (enable && video.volume === 0) video.volume = 1;
    video.muted = !enable;
    renderSound();
  });
  video.addEventListener('volumechange', renderSound);
  function show(enabled) {
    panel.hidden = !enabled;
    pendingSeek = null;
    select(chapters[0]);
    renderSound();
  }
  function snapshot(story) {
    if (video.hidden) return null;
    return { story, chapter: panel.hidden ? null : selectedChapter, playing: !video.paused && !video.ended,
      soundEnabled: !video.muted && video.volume > 0 };
  }
  return { show, snapshot };
}
