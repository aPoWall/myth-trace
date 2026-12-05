const CONFIG = Object.freeze({
  nodes: [
    { id: 'a', x: .23, y: .25 }, { id: 'b', x: .72, y: .28 }, { id: 'c', x: .47, y: .44 },
    { id: 'd', x: .31, y: .68 }, { id: 'e', x: .72, y: .66 },
  ],
  edges: [['a', 'b'], ['a', 'c'], ['a', 'd'], ['b', 'c'], ['b', 'e'], ['c', 'd'], ['c', 'e'], ['d', 'e']],
  rootMidi: 48, scale: [0, 2, 3, 5, 7, 8, 10], minMidi: 36, maxMidi: 81,
  referenceMidi: 55, referenceLength: .29, referenceAspect: 16 / 9,
  minLength: .06, maxLength: .60, nodeMargin: .045, minNodeGap: .035, historyLimit: 24,
  maxNodes: 20, maxStrings: 32, minDrawLength: .045, draftDash: [4, 5],
  pickRadius: .026, minPickPx: 24, maxPickPx: 44, handPickScale: 1.25,
  pinchOn: .34, pinchOff: .56, fingerExtension: .82, openFingerCount: 2,
  contactMotionMin: .0015, touchRadius: .014, releaseScale: 1.8, endpointMargin: .065,
  minTouchPx: 6, maxTouchPx: 15, cooldownMs: 145, maxSweep: .50,
  minVelocity: .16, maxVelocity: 1.35, velocityFloor: .12, velocityMinDtMs: 24,
  tuneCooldownMs: 135, tuneVelocity: .26, pointerVelocity: .46,
  visualHz: 8, damping: 4.2, pulseLifetimeMs: 1000, displacementPx: 14,
  strokeWidth: 1, outlineWidth: 3, nodeRadius: 4, activeRingRadius: 12, hitRadius: 3,
  color: '226,235,242', accent: '240,207,166', shadow: 'rgba(5,6,9,.78)',
});

const VERSION = 2;
const THUMB_TIP = 4, INDEX_TIP = 8, INDEX_MCP = 5, LITTLE_MCP = 17;
const TIP_JOINTS = [4, 8, 12, 16, 20];
const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const finitePoint = point => Number.isFinite(point?.x) && Number.isFinite(point?.y);
const copyNodes = nodes => nodes.map(node => ({ ...node }));
const copyEdges = edges => edges.map(edge => [...edge]);
const copyLayout = ({ nodes, edges }) => ({ nodes: copyNodes(nodes), edges: copyEdges(edges) });
const wireKey = (a, b) => a < b ? `${a}:${b}` : `${b}:${a}`;
const cross = (a, b) => a.x * b.y - a.y * b.x;
const offset = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// Segment projection and swept contact adapted from Constellation v8 (js/strings.js).
// Metric space here is screen pixels. Every input source uses the same wire geometry.
function project(point, a, b) {
  const delta = offset(b, a), lengthSquared = delta.x ** 2 + delta.y ** 2;
  const u = lengthSquared ? clamp(((point.x - a.x) * delta.x + (point.y - a.y) * delta.y) / lengthSquared) : 0;
  return { u, distance: Math.hypot(point.x - a.x - u * delta.x, point.y - a.y - u * delta.y) };
}

function swept(p, q, a, b) {
  const r = offset(q, p), s = offset(b, a), ap = offset(a, p);
  const denominator = cross(r, s);
  if (Math.abs(denominator) > Number.EPSILON) {
    const t = cross(ap, s) / denominator, u = cross(ap, r) / denominator;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return { u, distance: 0 };
  }
  const candidates = [project(p, a, b), project(q, a, b),
    { u: 0, distance: project(a, p, q).distance }, { u: 1, distance: project(b, p, q).distance }];
  return candidates.reduce((best, candidate) => candidate.distance < best.distance ? candidate : best);
}

export function createBeaconStringsField({ onPluck = () => {}, onChange = () => {}, config } = {}) {
  const cfg = { ...CONFIG, ...config };
  const historyLimit = clamp(Math.round(cfg.historyLimit) || 0, 0, CONFIG.historyLimit);
  const seed = copyLayout(cfg), seedNodes = new Map(seed.nodes.map(node => [node.id, node]));
  const seedWires = new Set(seed.edges.map(([a, b]) => wireKey(a, b)));
  const maxNodes = clamp(Math.floor(cfg.maxNodes), seed.nodes.length, CONFIG.maxNodes);
  const maxStrings = clamp(Math.floor(cfg.maxStrings), seed.edges.length, CONFIG.maxStrings);
  const pitches = [];
  for (let midi = cfg.minMidi; midi <= cfg.maxMidi; midi += 1) {
    if (cfg.scale.includes(((midi - cfg.rootMidi) % 12 + 12) % 12)) pitches.push(midi);
  }
  const quantize = raw => pitches.reduce((best, midi) => Math.abs(midi - raw) < Math.abs(best - raw) ? midi : best);
  const referenceLength = (a, b) => Math.hypot((a.x - b.x) * cfg.referenceAspect, a.y - b.y)
    / Math.hypot(cfg.referenceAspect, 1);
  let wires = [];
  const hands = new Map(), undoStack = [], redoStack = [];
  let { nodes, edges } = copyLayout(seed);
  let drag = null, pointer = null, tool = 'play';
  let width = cfg.referenceAspect, height = 1, diagonal = Math.hypot(width, height);
  let touchRadius = cfg.minTouchPx, pickRadius = cfg.minPickPx;

  const screen = point => ({ x: point.x * width, y: point.y * height });
  const spansEndpoint = (wire, id) => wire.aId === id || wire.bId === id;
  const isPlayable = u => u > cfg.endpointMargin && u < 1 - cfg.endpointMargin;
  const safeTime = time => Number.isFinite(time) ? time : performance.now();
  const layout = () => ({ nodes, edges });

  function syncLayout() {
    const active = new Map(wires.map(wire => [wire.id, wire]));
    const byId = new Map(nodes.map(node => [node.id, node]));
    wires = edges.map(([aId, bId]) => {
      const id = wireKey(aId, bId);
      const wire = active.get(id) || { id, pulse: null };
      const seedA = seedWires.has(id) ? seedNodes.get(aId) : null;
      const seedB = seedWires.has(id) ? seedNodes.get(bId) : null;
      return Object.assign(wire, { aId, bId, a: byId.get(aId), b: byId.get(bId), seedA, seedB });
    });
    sync();
  }

  function sync() {
    for (const wire of wires) {
      wire.start = screen(wire.a);
      wire.end = screen(wire.b);
      wire.length = distance(wire.start, wire.end) / diagonal;
      const seeded = wire.seedA && wire.seedB;
      const length = seeded ? referenceLength(wire.seedA, wire.seedB) : referenceLength(wire.a, wire.b);
      let pitch = cfg.referenceMidi + 12 * Math.log2(cfg.referenceLength / length);
      if (seeded) pitch += 12 * Math.log2(distance(screen(wire.seedA), screen(wire.seedB)) / (wire.length * diagonal));
      wire.midi = quantize(pitch);
      wire.tension = clamp((wire.length - cfg.minLength) / (cfg.maxLength - cfg.minLength));
    }
  }

  function resize(w, h) {
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0 || w === width && h === height) return;
    width = w;
    height = h;
    diagonal = Math.hypot(w, h);
    touchRadius = clamp(Math.min(w, h) * cfg.touchRadius, cfg.minTouchPx, cfg.maxTouchPx);
    pickRadius = clamp(Math.min(w, h) * cfg.pickRadius, cfg.minPickPx, cfg.maxPickPx);
    clearWireContacts();
    sync();
  }

  function strike(wire, u, velocity, fingerIndex, time, source, direction = 1) {
    wire.pulse = { time, u, velocity, direction };
    onPluck({
      id: wire.id, midi: wire.midi, fingerIndex, tension: wire.tension, velocity, u,
      x: wire.a.x + (wire.b.x - wire.a.x) * u, y: wire.a.y + (wire.b.y - wire.a.y) * u,
      length: wire.length, source,
    });
  }

  function follow(track, point, fingerIndex, time, source) {
    const current = screen(point);
    const previous = track.point;
    track.point = current;
    const dt = Math.max(cfg.velocityMinDtMs, time - track.time);
    track.time = time;
    if (!previous) return;
    const motion = offset(current, previous), travel = Math.hypot(motion.x, motion.y) / diagonal;
    if (travel > cfg.maxSweep) {
      track.contacts.clear();
      return;
    }
    for (const wire of wires) {
      if (drag && spansEndpoint(wire, drag.nodeId)) {
        track.contacts.delete(wire.id);
        continue;
      }
      const position = project(current, wire.start, wire.end);
      const touching = position.distance <= touchRadius * cfg.releaseScale && isPlayable(position.u);
      const contact = track.contacts.get(wire.id) || { touching: false, last: -Infinity };
      if (!contact.touching && travel >= cfg.contactMotionMin) {
        const hit = swept(previous, current, wire.start, wire.end);
        if (hit.distance <= touchRadius && isPlayable(hit.u)) {
          if (time - contact.last >= cfg.cooldownMs) {
            const velocity = clamp((travel * 1000 / dt - cfg.minVelocity) / (cfg.maxVelocity - cfg.minVelocity));
            const direction = Math.sign(cross(offset(wire.end, wire.start), motion)) || 1;
            strike(wire, hit.u, Math.max(cfg.velocityFloor, velocity), fingerIndex, time, source, direction);
            contact.last = time;
          }
          contact.touching = touching;
        }
      } else if (!touching) {
        // Leaving an already held contact only re-arms it for the next sweep.
        contact.touching = false;
      }
      track.contacts.set(wire.id, contact);
    }
  }

  function nearestNode(point, radius) {
    const p = screen(point);
    let best = null, nearest = radius;
    for (const node of nodes) {
      const distancePx = distance(p, screen(node));
      if (distancePx <= nearest) {
        nearest = distancePx;
        best = node;
      }
    }
    return best;
  }

  function startDrag(source, id, point, radius) {
    if (drag) return false;
    if (tool === 'draw') {
      const start = drawEndpoint(point, radius);
      drag = { kind: 'draw', source, id, radius, start, end: start, before: copyLayout(layout()) };
      return true;
    }
    const node = nearestNode(point, radius);
    if (!node) return false;
    drag = { kind: 'tune', source, id, nodeId: node.id, before: copyLayout(layout()), offset: offset(node, point),
      lastPreview: -Infinity, preview: null };
    return true;
  }

  function moveDrag(point, time) {
    if (drag.kind === 'draw') {
      drag.end = drawEndpoint(point, drag.radius);
      return;
    }
    const node = nodes.find(node => node.id === drag.nodeId);
    const next = { x: clamp(point.x + drag.offset.x, cfg.nodeMargin, 1 - cfg.nodeMargin),
      y: clamp(point.y + drag.offset.y, cfg.nodeMargin, 1 - cfg.nodeMargin) };
    if (distance(node, next) > Number.EPSILON
      && !nodes.some(other => other !== node && distance(next, other) < cfg.minNodeGap)) {
      const previousNotes = wires.map(wire => wire.midi);
      Object.assign(node, next);
      sync();
      let largestChange = 0;
      for (const [index, wire] of wires.entries()) {
        const change = Math.abs(wire.midi - previousNotes[index]);
        if (change > largestChange) {
          largestChange = change;
          drag.preview = wire;
        }
      }
    }
    if (drag.preview && time - drag.lastPreview >= cfg.tuneCooldownMs) {
      strike(drag.preview, .5, cfg.tuneVelocity, 1, time, 'tune');
      drag.lastPreview = time;
      drag.preview = null;
    }
  }

  function drawEndpoint(point, radius) {
    const bounded = { x: clamp(point.x, cfg.nodeMargin, 1 - cfg.nodeMargin),
      y: clamp(point.y, cfg.nodeMargin, 1 - cfg.nodeMargin) };
    return nearestNode(point, radius) || nodes.find(other => distance(other, bounded) < cfg.minNodeGap) || bounded;
  }

  function appendDraft({ start, end }) {
    if (edges.length >= maxStrings || start.id && start.id === end.id
      || distance(screen(start), screen(end)) / diagonal < cfg.minDrawLength
      || distance(start, end) < cfg.minNodeGap
      || start.id && end.id && wires.some(wire => wire.id === wireKey(start.id, end.id))) return false;
    const added = Number(!start.id) + Number(!end.id);
    if (nodes.length + added > maxNodes) return false;
    const used = new Set(nodes.map(node => node.id));
    let next = 1;
    const edge = [start, end].map(point => {
      if (point.id) return point.id;
      while (used.has(`n${next}`)) next += 1;
      const id = `n${next++}`;
      nodes.push({ id, x: point.x, y: point.y });
      return id;
    });
    edges.push(edge);
    syncLayout();
    return true;
  }

  function remember(stack, snapshot) {
    if (!historyLimit) return;
    stack.push(snapshot);
    if (stack.length > historyLimit) stack.shift();
  }

  function clearWireContacts() {
    for (const hand of hands.values()) hand.fingers.length = 0;
    if (pointer) pointer.track = newTrack();
  }

  function finishDrag(commit) {
    const edit = drag;
    const { before, nodeId } = edit;
    drag = null;
    clearWireContacts();
    let changed = false;
    if (edit.kind === 'draw') changed = commit && appendDraft(edit);
    else {
      const index = nodes.findIndex(node => node.id === nodeId);
      if (!commit) {
        ({ nodes, edges } = before);
        syncLayout();
      } else changed = distance(before.nodes[index], nodes[index]) > Number.EPSILON;
    }
    if (changed) {
      remember(undoStack, before);
      redoStack.length = 0;
      onChange(serialize(), getState());
    }
  }

  function newTrack() {
    return { point: null, time: 0, contacts: new Map() };
  }

  function pointerDown(point, time) {
    if (!finitePoint(point) || point.id == null || pointer) return false;
    time = safeTime(time);
    const editing = startDrag('pointer', point.id, point, pickRadius);
    if (tool === 'draw' && !editing) return false;
    pointer = { id: point.id, track: newTrack(), editing };
    if (editing) return true;
    follow(pointer.track, point, 1, time, 'pointer');
    let hit = null;
    for (const wire of wires) {
      if (drag && spansEndpoint(wire, drag.nodeId)) continue;
      const position = project(pointer.track.point, wire.start, wire.end);
      if (position.distance <= touchRadius && isPlayable(position.u) && (!hit || position.distance < hit.distance)) {
        hit = { ...position, wire };
      }
    }
    if (hit) {
      pointer.track.contacts.set(hit.wire.id, { touching: true, last: time });
      strike(hit.wire, hit.u, cfg.pointerVelocity, 1, time, 'pointer');
    }
    return true;
  }

  function pointerMove(point, time) {
    if (!pointer || point?.id !== pointer.id || !finitePoint(point)) return false;
    time = safeTime(time);
    if (pointer.editing) moveDrag(point, time);
    else follow(pointer.track, point, 1, time, 'pointer');
    return true;
  }

  function pointerUp(point, time) {
    if (!pointer || point?.id !== pointer.id) return false;
    pointerMove(point, time);
    const { editing } = pointer;
    pointer = null;
    if (editing) finishDrag(true);
    return true;
  }

  function pointerCancel(id) {
    if (!pointer || id !== pointer.id) return false;
    const { editing } = pointer;
    pointer = null;
    if (editing) finishDrag(false);
    return true;
  }

  function isPinched(hand, previous) {
    if (typeof hand.pinched === 'boolean') return hand.pinched;
    const points = hand.landmarks;
    if (![THUMB_TIP, INDEX_TIP, INDEX_MCP, LITTLE_MCP].every(index => finitePoint(points[index]))) return false;
    const span = distance(screen(points[INDEX_MCP]), screen(points[LITTLE_MCP]));
    return span > 0 && distance(screen(points[THUMB_TIP]), screen(points[INDEX_TIP])) / span
      < (previous ? cfg.pinchOff : cfg.pinchOn);
  }

  function isOpen(hand) {
    if (typeof hand.open === 'boolean') return hand.open;
    let observed = 0, extended = 0;
    for (let finger = 1; finger < TIP_JOINTS.length; finger += 1) {
      const tip = TIP_JOINTS[finger];
      const points = hand.landmarks;
      if (![tip, tip - 2, tip - 3].every(index => finitePoint(points[index]))) continue;
      const a = screen(points[tip]), b = screen(points[tip - 2]), c = screen(points[tip - 3]);
      const path = distance(a, b) + distance(b, c);
      if (path <= Number.EPSILON) continue;
      observed += 1;
      if (distance(a, c) / path >= cfg.fingerExtension) extended += 1;
    }
    return observed < cfg.openFingerCount || extended >= cfg.openFingerCount;
  }

  function updateHands(frame, time) {
    time = safeTime(time);
    const seen = new Set();
    for (const hand of frame || []) {
      if (hand?.stale || hand?.id == null || !finitePoint(hand.landmarks?.[INDEX_TIP])) continue;
      seen.add(hand.id);
      const state = hands.get(hand.id) || { pinched: false, fingers: [] };
      hands.set(hand.id, state);
      const index = hand.landmarks[INDEX_TIP];
      const pinched = isPinched(hand, state.pinched);
      if (pinched && !state.pinched) startDrag('hand', hand.id, index, pickRadius * cfg.handPickScale);
      if (drag?.source === 'hand' && drag.id === hand.id) {
        if (pinched) moveDrag(index, time);
        else finishDrag(true);
      }
      state.pinched = pinched;
      if (tool === 'draw' || pinched || !isOpen(hand)) {
        state.fingers.length = 0;
        continue;
      }
      for (const [finger, landmark] of TIP_JOINTS.entries()) {
        const point = hand.landmarks[landmark];
        if (!finitePoint(point)) state.fingers[finger] = null;
        else follow(state.fingers[finger] ||= newTrack(), point, finger, time, 'hand');
      }
    }
    if (drag?.source === 'hand' && !seen.has(drag.id)) finishDrag(false);
    for (const id of hands.keys()) if (!seen.has(id)) hands.delete(id);
  }

  function resetInput() {
    if (drag) finishDrag(false);
    pointer = null;
    hands.clear();
    for (const wire of wires) wire.pulse = null;
  }

  function setTool(next) {
    if (next !== 'play' && next !== 'draw') return false;
    if (tool !== next) {
      resetInput();
      tool = next;
    }
    return true;
  }

  function exportLayout() {
    return { version: VERSION, ...copyLayout(drag?.before || layout()) };
  }

  function serialize() {
    return { ...exportLayout(),
      undo: undoStack.map(copyLayout), redo: redoStack.map(copyLayout) };
  }

  function parseLayout(snapshot, legacy) {
    const candidate = snapshot?.nodes, connections = legacy ? seed.edges : snapshot?.edges;
    if (!Array.isArray(candidate) || candidate.length < seed.nodes.length || candidate.length > maxNodes
      || (legacy && candidate.length !== seed.nodes.length)
      || !Array.isArray(connections) || connections.length < seed.edges.length || connections.length > maxStrings) return null;
    const validNodes = new Map();
    for (const point of candidate) {
      if (typeof point?.id !== 'string' || validNodes.has(point.id)
        || (!seedNodes.has(point.id) && !/^n[1-9]\d*$/.test(point.id))
        || !finitePoint(point) || point.x < cfg.nodeMargin || point.x > 1 - cfg.nodeMargin
        || point.y < cfg.nodeMargin || point.y > 1 - cfg.nodeMargin
        || Array.from(validNodes.values()).some(other => distance(other, point) < cfg.minNodeGap)) return null;
      validNodes.set(point.id, { id: point.id, x: point.x, y: point.y });
    }
    if (seed.nodes.some(node => !validNodes.has(node.id))) return null;
    const seenEdges = new Set(), connected = new Set();
    for (const edge of connections) {
      if (!Array.isArray(edge) || edge.length !== 2) return null;
      const [a, b] = edge;
      if (a === b || !validNodes.has(a) || !validNodes.has(b)) return null;
      const id = wireKey(a, b);
      if (seenEdges.has(id)) return null;
      seenEdges.add(id);
      connected.add(a);
      connected.add(b);
    }
    if (connected.size !== validNodes.size || [...seedWires].some(wire => !seenEdges.has(wire))) return null;
    return { nodes: [...validNodes.values()], edges: copyEdges(connections) };
  }

  // Validate a portable drawing before the caller changes any part of a setup.
  function prepareLayout(snapshot) {
    const next = snapshot?.version === VERSION && parseLayout(snapshot, false);
    if (!next) throw new Error('Invalid Frame Strings layout');
    return () => {
      resetInput();
      if (JSON.stringify(layout()) === JSON.stringify(next)) return;
      remember(undoStack, copyLayout(layout()));
      redoStack.length = 0;
      ({ nodes, edges } = next);
      syncLayout();
      onChange(serialize(), getState());
    };
  }

  function parseHistory(snapshots = [], legacy) {
    if (!Array.isArray(snapshots)) return null;
    const retained = historyLimit > 0 ? snapshots.slice(-historyLimit)
      .map(value => parseLayout(legacy ? { nodes: value } : value, legacy)) : [];
    return retained.includes(null) ? null : retained;
  }

  function restore(saved) {
    const legacy = saved?.version === 1;
    if (!legacy && saved?.version !== VERSION) return false;
    const next = parseLayout(saved, legacy), undo = parseHistory(saved.undo, legacy), redo = parseHistory(saved.redo, legacy);
    if (!next || !undo || !redo) return false;
    resetInput();
    ({ nodes, edges } = next);
    undoStack.splice(0, undoStack.length, ...undo);
    redoStack.splice(0, redoStack.length, ...redo);
    syncLayout();
    return true;
  }

  function go(from, to) {
    resetInput();
    if (!from.length) return false;
    remember(to, layout());
    ({ nodes, edges } = from.pop());
    syncLayout();
    onChange(serialize(), getState());
    return true;
  }

  function getState() {
    return {
      nodes: copyNodes(nodes),
      strings: wires.map(({ id, aId, bId, a, b, midi, tension, length }) =>
        ({ id, aId, bId, a: { ...a }, b: { ...b }, midi, tension, length })),
      canUndo: undoStack.length > 0, canRedo: redoStack.length > 0, dragging: Boolean(drag),
      tool, drafting: drag?.kind === 'draw',
    };
  }

  function draw(ctx, time) {
    time = safeTime(time);
    ctx.save();
    for (const wire of wires) {
      const { start: a, end: b, pulse } = wire;
      const age = pulse ? (time - pulse.time) : Infinity;
      const energy = age >= 0 && age < cfg.pulseLifetimeMs ? pulse.velocity * Math.exp(-cfg.damping * age / 1000) : 0;
      const tuning = drag?.kind === 'tune' && spansEndpoint(wire, drag.nodeId);
      const color = energy || tuning ? cfg.accent : cfg.color;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      if (energy) {
        const length = wire.length * diagonal;
        const bend = Math.sin(age / 1000 * cfg.visualHz * Math.PI * 2) * cfg.displacementPx * pulse.direction * energy;
        ctx.quadraticCurveTo(a.x + (b.x - a.x) * pulse.u - (b.y - a.y) / length * bend,
          a.y + (b.y - a.y) * pulse.u + (b.x - a.x) / length * bend, b.x, b.y);
      } else ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = cfg.shadow;
      ctx.lineWidth = cfg.outlineWidth;
      ctx.stroke();
      ctx.strokeStyle = `rgba(${color},${clamp((tuning ? .82 : .48) + energy * .65)})`;
      ctx.lineWidth = cfg.strokeWidth + energy;
      ctx.stroke();
      if (energy > .1) {
        ctx.beginPath();
        ctx.arc(a.x + (b.x - a.x) * pulse.u, a.y + (b.y - a.y) * pulse.u, cfg.hitRadius * energy, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${color},${clamp(energy * 1.8)})`;
        ctx.fill();
      }
    }
    if (drag?.kind === 'draw') {
      const start = screen(drag.start), end = screen(drag.end);
      ctx.save();
      ctx.setLineDash(cfg.draftDash);
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.lineTo(end.x, end.y);
      ctx.lineWidth = cfg.outlineWidth;
      ctx.strokeStyle = cfg.shadow;
      ctx.stroke();
      ctx.lineWidth = cfg.strokeWidth;
      ctx.strokeStyle = `rgba(${cfg.accent},.96)`;
      ctx.stroke();
      ctx.setLineDash([]);
      for (const point of [start, end]) {
        ctx.beginPath();
        ctx.arc(point.x, point.y, cfg.activeRingRadius, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }
    for (const node of nodes) {
      const { x, y } = screen(node);
      const selected = node.id === drag?.nodeId;
      ctx.beginPath();
      ctx.arc(x, y, selected ? cfg.activeRingRadius : cfg.nodeRadius + 2, 0, Math.PI * 2);
      ctx.fillStyle = cfg.shadow;
      ctx.fill();
      ctx.lineWidth = cfg.strokeWidth;
      ctx.strokeStyle = `rgba(${selected ? cfg.accent : cfg.color},.8)`;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, cfg.nodeRadius * .5, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${selected ? cfg.accent : cfg.color},.95)`;
      ctx.fill();
      ctx.font = '11px ui-monospace, monospace';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 2;
      ctx.strokeStyle = cfg.shadow;
      const label = node.id.toUpperCase();
      ctx.strokeText(label, x + cfg.nodeRadius + 6, y);
      ctx.fillText(label, x + cfg.nodeRadius + 6, y);
    }
    ctx.restore();
  }

  syncLayout();
  return { resize, draw, updateHands, pointerDown, pointerMove, pointerUp, pointerCancel, resetInput,
    setTool, exportLayout, prepareLayout, serialize, restore, getState, undo: () => go(undoStack, redoStack), redo: () => go(redoStack, undoStack) };
}
