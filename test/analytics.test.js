import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAnalyticsStore } from '../utils/analytics.js';

function fixture(t) { const directory=fs.mkdtempSync(path.join(os.tmpdir(),'booth-analytics-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));return directory; }
const event=(id,environment='live')=>({id,name:'share_complete',site:'takeaway',environment});
test('analytics retries count once and persist across restarts, with local traffic separate',t=>{
  const directory=fixture(t);const store=createAnalyticsStore(directory);
  assert.equal(store.record([event('event-0001'),event('event-0002','test')]),true);
  store.record([event('event-0001')]);
  const restored=createAnalyticsStore(directory);restored.record([event('event-0001')]);
  assert.equal(restored.snapshot().counts.live.share_complete,1);
  assert.equal(restored.snapshot().counts.test.share_complete,1);
  assert.equal(restored.snapshot().recent.length,2);
});
test('analytics rejects malformed batches atomically and discards unapproved metadata',t=>{
  const store=createAnalyticsStore(fixture(t));
  for(const invalid of [null,{},[event('event-0001'),{...event('event-0002'),name:'pull'}],[{...event('event-0001'),id:undefined}],Array(31).fill(event('event-0001'))]) assert.equal(store.record(invalid),false);
  assert.deepEqual(store.snapshot().counts.live,{});
  store.record([{...event('event-0003'),photo:'secret-image',url:'photo-id',durationMs:-50,style:'lunar-pulse',mode:'local'}]);
  const clean=store.snapshot().recent[0];assert.equal(clean.photo,undefined);assert.equal(clean.url,undefined);assert.equal(clean.durationMs,0);assert.equal(clean.style,'lunar-pulse');assert.equal(clean.mode,'local');
});

test('portrait actions count once per photo and stay private in the public snapshot', t => {
  const directory = fixture(t);
  const photoId = '1796521267372-353f36';
  const store = createAnalyticsStore(directory);
  const download = (id, environment = 'live') => ({...event(id, environment), name: 'download_started', photoId});
  store.record([download('event-0001'), download('event-0002'), download('event-0003', 'test')]);
  const restored = createAnalyticsStore(directory);
  restored.record([download('event-0001'), {...download('event-0004'), photoId: '1796521267373-353f36'}], () => false);
  const snapshot = restored.snapshot();
  assert.equal(snapshot.counts.live.download_started, 3);
  assert.equal(snapshot.unique.live.downloads, 1);
  assert.equal(snapshot.unique.test.downloads, 1);
  assert.equal(JSON.stringify(snapshot).includes(photoId), false);
  assert.ok(restored.portraitActivity().live[photoId].downloads);
  assert.equal(Object.keys(restored.portraitActivity().live).length, 1);
  const historyFile = restored.historyPath(new Date().toISOString().slice(0,10));
  const history = fs.readFileSync(historyFile,'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(history.map(row=>row.id),['event-0001','event-0002','event-0003','event-0004']);
  assert.equal(history[0].photoId,photoId);
  assert.equal(history[3].photoId,undefined);
  assert.equal(restored.historyPath('../outside'),null);
});
