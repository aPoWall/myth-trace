import assert from 'node:assert/strict';
import { createRoomScore, measureRoom, roomMotifs, roomPhrases, sampleAt } from '../room-score.js';
import { createGestureMemory } from '../room-memory.js';
const score = createRoomScore();
const hand=(id,x,pinch)=>({id,tip:[x,.5],pinch});
const sample=(at,fingers,face=null)=>score.sample({fingers,face},at);
sample(0,[hand('one',.1,.9)]);
assert.equal(sample(400,[hand('one',.4,.9)]).scene,'hold');
sample(500,[hand('one',.6,.2)]);
assert.equal(sample(900,[hand('one',.6,.2)]).scene,'release');
assert.equal(sample(5000,[]).scene,'field');
assert.equal(sample(5400,[]).line.length,0);
const missing=createRoomScore();
missing.sample({fingers:[hand('one',.2,.9)]},0);
missing.sample({fingers:[hand('one',.7,.9)]},400);
assert.equal(missing.sample({fingers:[]},600).line.length,0);
assert.deepEqual(measureRoom({hands:[],faces:[{lastSeen:800,score:.8,bbox:{x:.1,y:.3,w:.3,h:.4}}]},1000).face,[.1,.3,.3,.4]);
assert.equal(measureRoom({hands:[],faces:[{lastSeen:1,score:.8}]},1000).face,null);
assert.equal(sampleAt([{t:5,scene:'hold'}],3),null);
assert.equal(sampleAt([{t:5,scene:'hold'}],1500),null);
assert.equal(sampleAt([{t:5,scene:'hold'}],50).scene,'hold');
assert.deepEqual(roomMotifs(['hold','release','portrait','field','portrait','hold','release','portrait'].map(scene=>({scene}))),{'hold / release / portrait':2,'portrait / hold / release':1});
console.log('Room score: sustained pinch, release, loss, fresh face, playback and phrase counts passed.');

const take = (id, time, events, session='session') => ({
  id, time, session, duration:30000, events:events.map(([t,scene])=>({t,scene})),
});
const a=take('a',10000,[[25000,'trace'],[28000,'hold']]);
const b=take('b',40000,[[130,'hold'],[4200,'release'],[6100,'field']]);
const matches=roomPhrases([b,a]);
assert.equal(matches.length,1);
assert.deepEqual(matches[0],{key:'trace / hold / release',count:1,
  parts:[{id:'a',from:25000,to:30000},{id:'b',from:0,to:6100}]});
assert.deepEqual(roomPhrases([a,{...b,time:70000}]),[]);
assert.deepEqual(roomPhrases([a,{...b,session:'another'}]),[]);
assert.deepEqual(roomPhrases([a,{...b,events:[{t:0,scene:'field'},...b.events]}]),[]);
const latest=take('later',100000,[[1200,'trace'],[2500,'hold'],[6000,'release']],'later run');
const same=roomPhrases([latest,a,b]).find(p=>p.key===matches[0].key);
assert.equal(same.count,2);
assert.deepEqual(same.parts,[{id:'later',from:1200,to:30000}]);
console.log('Room phrase ranges: boundary, repeated state, missing take, lost tracking, new session and latest occurrence passed.');

const remember=createGestureMemory();
assert.deepEqual(remember('hold',0),['hold']);
assert.deepEqual(remember('hold',400),[]);
assert.deepEqual(remember('release',850),['release']);
assert.deepEqual(remember('trace',1150),['trace','hold / release / trace']);
assert.deepEqual(remember('field',1600),[]);
assert.deepEqual(remember('portrait',2200),['portrait']);
assert.deepEqual(remember('trace',2400),['trace']);
assert.deepEqual(remember('hold',9000),['hold']);
console.log('Gesture memory: fixed vocabulary, counts, phrase, tracking loss and idle reset passed.');
