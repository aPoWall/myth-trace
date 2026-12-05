import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from './qa-browser.mjs';

const origin = process.env.MYTHTRACE_TEST_ORIGIN || 'http://127.0.0.1:18976';
const browser = await chromium.launch({channel:'chrome', args:['--use-angle=metal','--mute-audio']});
const errors = [];
async function openStudio() {
  const page = await browser.newPage({viewport:{width:1200,height:760}});
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.deviceRequests = 0;
    navigator.mediaDevices.getUserMedia = async () => {
      window.deviceRequests++;
      throw new DOMException('No test devices', 'NotAllowedError');
    };
  });
  await page.goto(origin + '/?panel=light');
  await page.locator('[data-setup-library] summary').click();
  return page;
}
const el = (page, key) => page.locator('[data-' + key + ']');
const base = { format:'mythtrace-geometry', version:1, layers:{mesh:.84}, palette:'frost', harmony:'fifths', shadow:null };
async function loadJSON(page, key, data) {
  await el(page,key).setInputFiles({name:'setup.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
}
async function download(page, key) {
  const [file] = await Promise.all([page.waitForEvent('download'), el(page,key).click()]);
  return { filename:file.suggestedFilename(), data:JSON.parse(await readFile(await file.path(),'utf8')) };
}
async function state(page) {
  return page.evaluate(() => {
    const node = attr => document.querySelector('[data-' + attr + ']');
    return [node('score-template').value, node('score-tempo').valueAsNumber, node('score-level').valueAsNumber,
      node('score-travel').valueAsNumber, node('score-follow-strings').checked, node('score-follow-geometry').value,
      node('geometry-palette').value, node('geometry-harmony').value, node('score-start').getAttribute('aria-pressed')];
  });
}
try {
  const page = await openStudio();
  await loadJSON(page, 'geometry-file', base);
  await page.waitForFunction(() => document.querySelector('[data-geometry-palette]').value === 'frost');
  await el(page,'score-template').selectOption('train');
  await el(page,'score-tempo').fill('61');
  await el(page,'score-level').fill('39');
  await el(page,'score-travel').fill('8');
  await el(page,'score-follow-geometry').selectOption('live');
  await el(page,'setup-name').fill('Ледяной поезд');
  await el(page,'setup-save').click();
  const first = await download(page,'setup-export');
  assert.match(first.filename,/Ледяной поезд/u);
  assert.equal(first.data.beaconScore.bpm,61);
  assert.equal(first.data.palette,'frost');
  assert.equal('active' in first.data.beaconScore,false);

  await loadJSON(page,'setup-file',{...base, palette:'trace', harmony:'solo'});
  await page.waitForFunction(() => document.querySelector('[data-geometry-palette]').value === 'trace');
  const firstState = ['train',61,39,8,true,'live','frost','fifths','false'];
  assert.deepEqual(await state(page),[...firstState.slice(0,6),'trace','solo','false']);
  await el(page,'score-template').selectOption('veil');
  await el(page,'score-follow-strings').uncheck();
  await el(page,'setup-name').fill('Тихий след');
  await el(page,'setup-save').click();
  const second = await download(page,'setup-export');
  const secondState = await state(page);
  await page.reload();
  await page.locator('[data-setup-library] summary').click();
  const list = el(page,'setup-list');
  await list.selectOption({label:'Ледяной поезд'});
  await el(page,'setup-recall').click();
  assert.deepEqual(await state(page),firstState);
  await list.selectOption({label:'Тихий след'});
  await el(page,'setup-recall').click();
  assert.deepEqual(await state(page),secondState);

  const fresh = await openStudio();
  await loadJSON(fresh,'setup-file',first.data);
  await fresh.waitForFunction(() => document.querySelector('[data-score-tempo]').value === '61');
  assert.deepEqual(await state(fresh),firstState);
  await el(fresh,'score-start').click();
  await fresh.waitForFunction(() => document.querySelector('[data-beacon-score-status]').textContent.includes('Night train'));
  await loadJSON(fresh,'geometry-file',second.data);
  await fresh.waitForFunction(() => document.querySelector('[data-score-template]').value === 'veil');
  assert.deepEqual(await state(fresh),[...secondState.slice(0,-1),'true']);
  await el(fresh,'score-start').click();
  const bad = {...first.data, beaconScore:{...first.data.beaconScore,bpm:0}};
  await loadJSON(fresh,'geometry-file',bad);
  await fresh.waitForFunction(() => document.querySelector('[data-sotnik-status]').textContent.includes('Could not open'));
  assert.deepEqual(await state(fresh),secondState);
  assert.equal(await fresh.evaluate(()=>window.deviceRequests),0);
  assert.equal(await page.evaluate(()=>window.deviceRequests),0);
  await fresh.setViewportSize({width:390,height:844});
  for (const key of ['setup-name','setup-list','setup-save','setup-recall','setup-export','setup-import']) {
    const control = el(fresh,key);
    await control.scrollIntoViewIfNeeded();
    const box = await control.boundingBox();
    assert.ok(box && box.x >= -1 && box.x + box.width <= 391, key + ' overflows');
  }
  assert.deepEqual(errors,[]);
  console.log('PASS · two named local setups after reload, Unicode export, fresh-profile import, old geometry, live recall, invalid score atomic, no devices, 390 px');
} finally { await browser.close(); }
