import { CONFIG } from './config.js';

// Fixed vocabulary shared by the pointer and camera. Only counters leave this function.
const gestures = new Set(['trace', 'portrait', 'hold', 'release', 'pair']);
export function createGestureMemory() {
  let recent = [], last = '', previousSample = -Infinity;
  return (scene, time) => {
    if (time - previousSample > CONFIG.roomScore.traceMs) { recent=[]; last=''; }
    previousSample=time;
    if (!gestures.has(scene)) { recent=[]; last=''; return []; }
    if (scene===last) return [];
    last=scene;
    recent=[...recent.slice(-2),scene];
    return recent.length===3 ? [scene,recent.join(' / ')] : [scene];
  };
}

// A separate small database keeps the existing video archive readable in older tabs.
export async function openGestureCounts() {
  const request = indexedDB.open('mythtrace.gesture-counts', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('counts',{keyPath:'key'});
  const db = await new Promise((ok,fail)=>{
    request.onsuccess=()=>ok(request.result); request.onerror=()=>fail(request.error);
  });
  return {
    add(source, keys) {
      return new Promise((ok,fail)=>{
        const tx=db.transaction('counts','readwrite'), store=tx.objectStore('counts');
        tx.oncomplete=ok; tx.onabort=tx.onerror=()=>fail(tx.error);
        for (const gesture of keys) {
          const key=source+' · '+gesture, read=store.get(key);
          read.onsuccess=()=>store.put({key,count:(read.result?.count||0)+1});
        }
      });
    },
    all() {
      const read=db.transaction('counts').objectStore('counts').getAll();
      return new Promise((ok,fail)=>{read.onsuccess=()=>ok(read.result);read.onerror=()=>fail(read.error);});
    },
  };
}
