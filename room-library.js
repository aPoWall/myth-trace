import { CONFIG } from './config.js?v=20261204.3';

const settings = CONFIG.roomScore;
const requestResult = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export async function openRoomLibrary() {
  const request = indexedDB.open('mythtrace.room-score', 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore('takes', {keyPath:'id'});
    request.result.createObjectStore('parts', {keyPath:['take','n']});
  };
  const db = await requestResult(request);
  function mutate(work) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['parts','takes'], 'readwrite');
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error || Error('Storage write interrupted'));
      work(tx.objectStore('parts'), tx.objectStore('takes'));
    });
  }
  const range = id => IDBKeyRange.bound([id,0],[id,Number.MAX_SAFE_INTEGER]);
  return {
    list: () => requestResult(db.transaction('takes').objectStore('takes').getAll()),
    parts: id => requestResult(db.transaction('parts').objectStore('parts').getAll(range(id))),
    write: (part, take) => mutate((parts,takes) => { parts.put(part); takes.put(take); }),
    remove: id => mutate((parts,takes) => { parts.delete(range(id)); takes.delete(id); }),
  };
}

// MediaRecorder receives the camera track directly. Encoding continues when a tab
// is hidden and the browser suspends its animation frames.
export function createRoomRecorder(library, onLimit, onFailure) {
  let segment = null, stream = null, session = '', running = false, queue = Promise.resolve();
  let bytes = 0, pending = 0, timer = null, failure = '', stopping = null;
  let limitReached = false, previousState = '', recovery = null;
  const mime = () => ['video/webm;codecs=vp8','video/mp4','video/webm'].find(t => MediaRecorder.isTypeSupported(t));
  function fail(error) {
    if (failure) return;
    failure = error.message || String(error);
    void stop();
    onFailure(failure);
  }
  function beginSegment() {
    const type = mime();
    if (!type) throw Error('This browser has no supported camera recorder.');
    const encoder = new MediaRecorder(stream, {mimeType:type, videoBitsPerSecond:settings.videoBitsPerSecond});
    let resolveDone;
    const s = {encoder, id:crypto.randomUUID(), time:Date.now(), start:performance.now(),
      done:new Promise(r => { resolveDone = r; }), samples:[], events:[], size:0, n:0};
    segment = s;
    encoder.ondataavailable = ({data}) => {
      if (!data.size || failure) return;
      const duration = Math.round(performance.now()-s.start);
      const part = {take:s.id, n:s.n++, blob:data, samples:s.samples.splice(0)};
      s.size += data.size;
      const take = {id:s.id, session, time:s.time, size:s.size, duration, mime:encoder.mimeType, events:s.events.slice()};
      bytes += data.size;
      pending++;
      queue = queue.then(async () => {
        if (failure) return;
        try {
          if (bytes > settings.libraryBytes) throw Error('Local library full. Export a take, then remove it to make room.');
          await library.write(part,take);
        } catch (error) {
          recovery = {blob:data, name:s.id+'-part-'+part.n};
          fail(error);
        }
      }).finally(() => { pending--; });
    };
    encoder.onerror = event => fail(event.error || Error('Camera recorder interrupted'));
    encoder.onstop = () => {
      clearTimeout(timer);
      if (segment === s) segment = null;
      resolveDone();
      if (running) {
        running=false;
        void queue.then(() => {
          if (!failure && limitReached) onLimit();
          else if (!failure) onFailure('Camera recording ended');
        });
      }
    };
    encoder.start(settings.chunkMs);
    timer = setTimeout(() => { if (encoder.state === 'recording') { limitReached=true; encoder.stop(); } }, settings.segmentMs);
  }
  async function stop() {
    if (stopping) return stopping;
    running = false; clearTimeout(timer);
    const s = segment;
    if (s?.encoder.state === 'recording') s.encoder.stop();
    stopping = (async () => { if (s) await s.done; await queue; stream = null; })();
    try { await stopping; } finally { stopping = null; }
  }
  return {
    async start(cameraStream) {
      if (running || segment || stopping) return;
      if (!window.MediaRecorder) throw Error('This browser cannot record video.');
      bytes = (await library.list()).reduce((sum,t) => sum+t.size,0);
      if (bytes >= settings.libraryBytes) throw Error('Local library full.');
      stream = cameraStream; session = crypto.randomUUID(); failure = ''; recovery = null;
      previousState = ''; limitReached=false; running = true;
      try { beginSegment(); } catch (error) { running = false; throw error; }
    },
    observe(result, measurement, now) {
      if (!running || !segment) return;
      const t = Math.round(now-segment.start);
      if (t < 0) return;
      segment.samples.push({t, face:measurement.face, tips:measurement.fingers.map(f => f.tip), scene:result.scene});
      if (previousState !== result.scene || !segment.events.length) {
        segment.events.push({t, scene:result.scene}); previousState = result.scene;
      }
    },
    stop, busy: () => Boolean(running || segment || pending || stopping),
    recovery: () => recovery,
  };
}
