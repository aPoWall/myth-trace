import assert from 'node:assert/strict';
import test from 'node:test';
import { createBeaconStringsField } from '../beacon-strings-field.js';

const cMinor = new Set([0, 2, 3, 5, 7, 8, 10]);

function makeField(config) {
  const plucks = [], changes = [];
  const field = createBeaconStringsField({ config, onPluck: event => plucks.push(event),
    onChange: state => changes.push(state) });
  field.resize(1000, 600);
  return { field, plucks, changes };
}

function hand(tips, pinched, extra) {
  const landmarks = Array.from({ length: 21 }, () => ({ x: .1, y: .1 }));
  for (const [index, point] of Object.entries(tips)) landmarks[Number(index)] = point;
  return { id: 'performer', landmarks, pinched, ...extra };
}

test('moving an endpoint retunes attached wires and commits a single reversible edit', () => {
  const { field, plucks, changes } = makeField();
  const before = field.serialize();
  const [node] = before.nodes;
  const initial = field.getState().strings;
  const anchored = initial.find(wire => wire.aId === node.id);
  const other = initial.find(wire => wire.aId !== node.id && wire.bId !== node.id);
  assert.ok(initial.every(wire => cMinor.has(wire.midi % 12)));

  field.pointerDown({ id: 1, x: node.x, y: node.y }, 0);
  field.pointerMove({ id: 1, x: .43, y: node.y }, 100);
  const preview = field.getState();
  assert.equal(preview.dragging, true);
  assert.equal(preview.strings.find(wire => wire.id === other.id).midi, other.midi);
  assert.ok(preview.strings.find(wire => wire.id === anchored.id).midi > anchored.midi);
  assert.ok(plucks.some(event => event.source === 'tune' && cMinor.has(event.midi % 12)));
  assert.deepEqual(field.serialize().nodes, before.nodes);
  assert.equal(changes.length, 0);

  field.pointerUp({ id: 1, x: .43, y: node.y }, 200);
  assert.equal(field.getState().dragging, false);
  assert.equal(changes.length, 1);
  const after = field.serialize();
  assert.equal(after.nodes[0].x, .43);
  assert.equal(field.getState().canUndo, true);
  assert.equal(field.undo(), true);
  assert.deepEqual(field.serialize().nodes, before.nodes);
  assert.equal(field.getState().canRedo, true);
  assert.equal(field.redo(), true);
  assert.deepEqual(field.serialize(), after);
});

test('a pointer cancel or disappearing pinched hand discards the preview', () => {
  const { field, changes } = makeField();
  const before = field.serialize();
  const [node] = before.nodes;
  field.pointerDown({ ...node, id: 3 }, 0);
  field.pointerMove({ id: 3, x: .43, y: node.y }, 100);
  assert.equal(field.pointerCancel(3), true);

  field.updateHands([hand({ 8: node }, true)], 200);
  field.updateHands([hand({ 8: { x: .43, y: node.y } }, true)], 300);
  assert.equal(field.getState().nodes[0].x, .43);
  field.updateHands([hand({ 8: node }, true, { stale: true })], 400);
  assert.equal(field.getState().dragging, false);
  assert.deepEqual(field.getState().nodes, before.nodes);
  assert.equal(field.getState().canUndo, false);
  assert.equal(changes.length, 0);
});

test('pinch release locks the last pinched index position and saved undo history restores', () => {
  const { field } = makeField();
  const [node] = field.serialize().nodes;
  field.updateHands([hand({ 8: node }, true)], 0);
  field.updateHands([hand({ 4: { x: .2, y: .3 }, 8: { x: .43, y: .29 } }, true)], 100);
  field.updateHands([hand({ 8: { x: .60, y: .39 } }, false)], 200);
  const committed = JSON.parse(JSON.stringify(field.serialize()));
  assert.equal(committed.nodes[0].x, .43);
  assert.equal(committed.nodes[0].y, .29);
  const reopened = makeField().field;
  assert.equal(reopened.restore(committed), true);
  assert.deepEqual(reopened.serialize(), committed);
  assert.equal(reopened.getState().canUndo, true);
  assert.equal(reopened.restore({ ...committed, nodes: committed.nodes.slice(1) }), false);
  assert.deepEqual(reopened.serialize(), committed);
  assert.equal(reopened.undo(), true);
  assert.equal(reopened.serialize().nodes[0].x, node.x);
  const undone = reopened.serialize();
  const later = makeField().field;
  assert.equal(later.restore(undone), true);
  assert.equal(later.redo(), true);
  assert.deepEqual(later.serialize(), committed);
  assert.equal(later.restore({ ...committed, undo: [committed.nodes.slice(1)] }), false);
  assert.deepEqual(later.serialize(), committed);
});

test('a swept open-hand crossing is independent per finger and reacquisition cannot invent a crossing', () => {
  const { field, plucks } = makeField();
  const above = { 8: { x: .42, y: .19 }, 12: { x: .51, y: .19 } };
  const below = { 8: { x: .42, y: .31 }, 12: { x: .51, y: .31 } };
  field.updateHands([hand(above, false)], 0);
  field.updateHands([hand(below, false)], 60);
  assert.deepEqual(plucks.map(event => event.fingerIndex), [1, 2]);
  assert.ok(plucks.every(event => event.tension >= 0 && event.tension <= 1));
  assert.ok(plucks.every(event => event.u > .2 && event.u < .8 && cMinor.has(event.midi % 12)));

  field.updateHands([hand(below, false)], 90);
  field.updateHands([], 100);
  field.updateHands([hand(above, false)], 200);
  assert.equal(plucks.length, 2);
});

test('clicking the playable part of a wire strikes once even when the pointer leaves it', () => {
  const { field, plucks } = makeField();
  const [wire] = field.getState().strings;
  const center = { id: 5, x: (wire.a.x + wire.b.x) / 2, y: (wire.a.y + wire.b.y) / 2 };
  field.pointerDown(center, 0);
  field.pointerMove({ ...center, y: .20 }, 40);
  field.pointerUp({ ...center, y: .20 }, 80);
  assert.deepEqual(plucks.map(event => event.id), [wire.id]);
});

test('raw thumb and index landmarks grip with hysteresis and commit on release', () => {
  const { field } = makeField();
  const [node] = field.serialize().nodes;
  function rawHand(x, spanFraction) {
    return hand({
      4: { x: x + .08 * spanFraction, y: node.y }, 8: { x, y: node.y },
      5: { x: x - .04, y: node.y + .10 }, 17: { x: x + .04, y: node.y + .10 },
    });
  }
  field.updateHands([rawHand(node.x, .7)], 0);
  field.updateHands([rawHand(node.x, .2)], 30);
  field.updateHands([rawHand(.38, .45)], 100);
  assert.equal(field.getState().dragging, true);
  field.updateHands([rawHand(.50, .7)], 200);
  assert.equal(field.getState().dragging, false);
  assert.equal(field.serialize().nodes[0].x, .38);
});

test('a folded hand passing over a wire does not play until it opens', () => {
  const { field, plucks } = makeField();
  function shape(y, folded) {
    const points = { 4: { x: .30, y: .12 } };
    for (const [i, tip] of [8, 12, 16, 20].entries()) {
      const x = .39 + i * .04;
      points[tip] = { x, y };
      points[tip - 2] = { x, y: y + .05 };
      points[tip - 3] = { x, y: y + (folded ? .02 : .12) };
    }
    return hand(points);
  }
  field.updateHands([shape(.19, true)], 0);
  field.updateHands([shape(.31, true)], 60);
  assert.equal(plucks.length, 0);
  field.updateHands([shape(.19, false)], 120);
  field.updateHands([shape(.31, false)], 180);
  assert.deepEqual(plucks.map(event => event.fingerIndex), [1, 2, 3, 4]);
});

test('a stage resize keeps an active pointer edit usable and recomputes display geometry', () => {
  const { field } = makeField();
  const [node] = field.getState().nodes;
  field.pointerDown({ ...node, id: 11 }, 0);
  field.resize(600, 1000);
  field.pointerUp({ id: 11, x: .42, y: .29 }, 100);
  assert.equal(field.getState().canUndo, true);
  assert.equal(field.serialize().nodes[0].x, .42);
});

test('undo history is bounded and changing a node after undo clears redo', () => {
  const { field } = makeField({ historyLimit: 2 });
  const edit = (x, time) => {
    const [node] = field.getState().nodes;
    field.pointerDown({ ...node, id: 6 }, time);
    field.pointerUp({ id: 6, x, y: node.y }, time + 60);
  };
  edit(.28, 0);
  edit(.33, 100);
  edit(.38, 200);
  assert.equal(field.undo(), true);
  assert.equal(field.undo(), true);
  assert.equal(field.undo(), false);
  assert.equal(field.serialize().nodes[0].x, .28);
  edit(.30, 300);
  assert.equal(field.redo(), false);
});

test('draw snaps to reusable nodes and ignores duplicate and empty draws', () => {
  const { field, plucks, changes } = makeField();
  const before = field.getState();
  assert.equal(field.setTool('draw'), true);
  field.pointerDown({ id: 20, x: .241, y: .252 }, 0);
  field.pointerMove({ id: 20, x: .71, y: .66 }, 100);
  assert.equal(field.getState().drafting, true);
  assert.equal(field.getState().strings.length, before.strings.length);
  field.pointerUp({ id: 20, x: .71, y: .66 }, 130);
  const after = field.getState();
  assert.deepEqual(after.nodes, before.nodes);
  assert.equal(after.strings.length, before.strings.length + 1);
  assert.deepEqual([after.strings.at(-1).aId, after.strings.at(-1).bId], ['a', 'e']);
  assert.equal(field.getState().drafting, false);
  assert.ok(cMinor.has(after.strings.at(-1).midi % 12));

  field.pointerDown({ id: 20, x: .72, y: .66 }, 200);
  field.pointerUp({ id: 20, x: .23, y: .25 }, 300);
  field.pointerDown({ id: 20, x: .85, y: .40 }, 400);
  field.pointerUp({ id: 20, x: .86, y: .40 }, 500);
  assert.equal(changes.length, 1);
  assert.equal(plucks.length, 0);
});

test('free pinch drawing commits two endpoints atomically and persists both history directions', () => {
  const { field } = makeField();
  field.setTool('draw');
  const before = field.serialize();
  const start = { x: .14, y: .36 }, end = { x: .83, y: .49 };
  field.updateHands([hand({ 8: start }, true)], 0);
  field.updateHands([hand({ 8: end }, true)], 100);
  assert.equal(field.getState().drafting, true);
  assert.deepEqual(field.serialize(), before);
  field.updateHands([hand({ 8: { x: .88, y: .52 } }, false)], 200);
  const after = field.serialize();
  assert.equal(after.nodes.length, before.nodes.length + 2);
  assert.deepEqual(after.nodes.slice(-2).map(({ x, y }) => ({ x, y })), [start, end]);
  assert.equal(field.undo(), true);
  assert.deepEqual(field.serialize().nodes, before.nodes);
  assert.deepEqual(field.serialize().edges, before.edges);
  const reopened = makeField().field;
  assert.equal(reopened.restore(JSON.parse(JSON.stringify(field.serialize()))), true);
  assert.equal(reopened.getState().tool, 'play');
  assert.equal(reopened.redo(), true);
  assert.deepEqual(reopened.serialize(), after);
  assert.equal(reopened.undo(), true);
  assert.deepEqual(reopened.serialize().edges, before.edges);
});

test('draw cancellation, tool changes and capacity limits leave no loose endpoints', () => {
  const { field, changes } = makeField({ maxNodes: 6, maxStrings: 9 });
  const before = field.serialize();
  field.setTool('draw');
  field.pointerDown({ id: 21, x: .14, y: .36 }, 0);
  field.pointerMove({ id: 21, x: .83, y: .49 }, 100);
  field.pointerCancel(21);
  assert.deepEqual(field.serialize(), before);
  field.pointerDown({ id: 21, x: .14, y: .36 }, 200);
  field.pointerUp({ id: 21, x: .83, y: .49 }, 300);
  assert.deepEqual(field.serialize(), before);

  field.pointerDown({ id: 21, x: .23, y: .25 }, 400);
  field.pointerUp({ id: 21, x: .83, y: .49 }, 500);
  assert.equal(field.getState().nodes.length, 6);
  assert.equal(field.getState().strings.length, 9);
  const after = field.serialize();
  field.pointerDown({ id: 21, x: .23, y: .25 }, 600);
  field.pointerUp({ id: 21, x: .72, y: .66 }, 700);
  assert.deepEqual(field.serialize(), after);
  field.pointerDown({ id: 21, x: .14, y: .36 }, 800);
  field.setTool('play');
  assert.equal(field.getState().drafting, false);
  assert.equal(field.pointerUp({ id: 21, x: .83, y: .49 }, 900), false);
  assert.equal(changes.length, 1);
});

test('version one position snapshots and their history restore with seeded topology', () => {
  const { field } = makeField();
  const seed = field.serialize().nodes;
  const moved = seed.map((node, index) => index ? node : { ...node, x: .35 });
  assert.equal(field.restore({ version: 1, nodes: moved, undo: [seed] }), true);
  assert.equal(field.getState().strings.length, 8);
  assert.deepEqual(field.getState().nodes, moved);
  assert.equal(field.undo(), true);
  assert.deepEqual(field.getState().nodes, seed);
  assert.equal(field.redo(), true);
  assert.deepEqual(field.getState().nodes, moved);
});
