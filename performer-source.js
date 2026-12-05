// Older callers can omit input availability when supplying measured landmarks directly.
export function performerActive(frame) {
  return frame?.performerSource === 'clip' || frame?.camera?.active;
}
