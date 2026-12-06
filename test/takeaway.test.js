import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import sharp from 'sharp';
import request from 'supertest';
import {createApp} from '../app.js';
import {config} from '../config.js';
import {createReviewStore} from '../utils/reviews.js';

test('public takeaway exposes only the finished photo and forwards historical links to the branded viewer',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'lunar-takeaway-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const photos=path.join(dir,'photos');
  const runtime={...config,reviewToken:'test-access',allowedOrigins:['https://photobooth.lightboxlive.io'],
    print:{autoSubmit:false,prepareStrips:false},
    publicTakeawayUrl:'https://photobooth.lightboxlive.io/riiffs/',
    publicPhotoOrigin:'https://photos.example.com',directories:{photos,uploads:path.join(dir,'uploads')}};
  const app=createApp({config:runtime,editor:{
    upload:async()=> 'https://test.invalid/source.jpg',
    edit:async()=>`data:image/jpeg;base64,${image.toString('base64')}`,
  }});
  const store=createReviewStore(photos),id='1796064163022-83089f';
  const image=await sharp({create:{width:120,height:180,channels:3,background:'#eecddd'}}).jpeg().toBuffer();
  await fs.writeFile(path.join(photos,id+'.jpg'),image);
  await fs.writeFile(path.join(photos,id+'-postcard.jpg'),image);
  store.start({id,prompt:'Private prompt',portraitContext:{peopleCount:1,treatment:'blush'}},image);
  store.finish(id,'completed',{compositionPending:true,compositionVersion:3});
  const pending=await request(app).get(`/api/takeaways/${id}`).expect(503);
  assert.equal(pending.body.code,'portrait_pending');
  assert.equal(pending.headers['retry-after'],'3');
  await request(app).get(`/takeaway/${id}`).expect(302)
    .expect('Location',`https://photobooth.lightboxlive.io/riiffs/#/takeaway/${id}`);
  store.finish(id,'completed',{compositionPending:false});
  const ready=await request(app).get(`/api/takeaways/${id}`).set('Origin','https://photobooth.lightboxlive.io').expect(200);
  assert.equal(ready.headers['access-control-allow-origin'],'https://photobooth.lightboxlive.io');
  assert.deepEqual(ready.body,{photo:`/photos/${id}-postcard.jpg`,filename:`Riiffs-Lunar-${id}.jpg`});
  assert.match(ready.headers['cache-control'],/no-store/);
  await request(app).get(ready.body.photo).expect(200).expect('Content-Type',/image\/jpeg/);
  await request(app).get(`/api/reviews/${id}/assets/input`).expect(401);
  const preview=await request(app).get('/api/reviews/preview/blush').set('Authorization','Bearer test-access').expect(200);
  assert.equal(preview.body.shareUrl,`https://photobooth.lightboxlive.io/riiffs/#/takeaway/${id}`);
  const downloadEvents = [1, 2].map(number => ({
    id: `takeaway-download-${number}`, name: 'download_started', site: 'takeaway', environment: 'live', photoId: id,
  }));
  await request(app).post('/api/analytics').set('Origin','https://photobooth.lightboxlive.io')
    .set('Content-Type','text/plain').send(JSON.stringify({events:downloadEvents})).expect(204);
  const publicStatus = await request(app).get('/api/status').expect(200);
  assert.equal(publicStatus.body.analytics.unique.live.downloads,1);
  assert.equal(JSON.stringify(publicStatus.body.analytics).includes(id),false);
  await request(app).get('/api/reviews/analytics/takeaway').expect(401);
  const privateActivity = await request(app).get('/api/reviews/analytics/takeaway')
    .set('Authorization','Bearer test-access').expect(200);
  assert.ok(privateActivity.body.live[id].downloads);
  const historyPath = '/api/reviews/analytics/history/'+new Date(privateActivity.body.live[id].downloads).toISOString().slice(0,10);
  await request(app).get(historyPath).expect(401);
  const archive = await request(app).get(historyPath).set('Authorization','Bearer test-access').expect(200)
    .buffer(true).parse((response, callback)=>{
      let body='';
      response.setEncoding('utf8');
      response.on('data', chunk=>{body+=chunk;});
      response.on('end',()=>callback(null,body));
    });
  assert.equal(archive.body.trim().split('\n').length,2);
  store.finish(id,'composition_failed');
  assert.equal((await request(app).get(`/api/takeaways/${id}`).expect(503)).body.code,'portrait_failed');
  await request(app).get('/api/takeaways/1796064163022-000000').expect(404);
  await request(app).get('/api/takeaways/not-a-photo').expect(400);
  const legacy='1796064163023-000000';await fs.writeFile(path.join(photos,legacy+'.jpg'),image);
  assert.equal((await request(app).get(`/api/takeaways/${legacy}`).expect(200)).body.photo,`/photos/${legacy}.jpg`);
  const generated=await request(app).post('/submit').field('style','dramatic-pose')
    .field('portraitContext',JSON.stringify({peopleCount:1,treatment:'blush'})).attach('photo',image,'guest.jpg').expect(200);
  assert.equal(generated.body.output.shareUrl,`https://photobooth.lightboxlive.io/riiffs/#/takeaway/${generated.body.output.photoId}`);
});
