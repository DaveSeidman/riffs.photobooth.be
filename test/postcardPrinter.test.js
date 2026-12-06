import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import sharp from 'sharp';
import request from 'supertest';
import {createApp} from '../app.js';
import {config} from '../config.js';
import {createPostcardPrinter} from '../utils/postcardPrinter.js';

test('only the final branded postcard reaches the printer, once, through an authenticated multipart upload',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'lunar-postcard-print-'));
  const received=[],bridge=express();
  const upload=multer({dest:path.join(dir,'bridge-uploads')});
  bridge.use((req,res,next)=>req.get('authorization')==='Bearer printer-test-token'?next():res.sendStatus(401));
  bridge.post('/print',upload.single('file'),(req,res)=>{
    received.push({path:req.file.path,key:req.get('idempotency-key')});
    res.status(202).json({jobId:'test-print-job',dryRun:true});
  });
  bridge.get('/status',(_req,res)=>res.json({printer:'Test_QW410',dryRun:true,queued:0,printing:null,jobs:[]}));
  const server=await new Promise(resolve=>{const server=bridge.listen(0,'127.0.0.1',()=>resolve(server));});
  const settings={autoSubmit:true,prepareStrips:false,serverUrl:`http://127.0.0.1:${server.address().port}/print`,token:'printer-test-token'};
  const photos=path.join(dir,'photos');
  const source=await sharp({create:{width:120,height:180,channels:3,background:'#2244aa'}}).jpeg().toBuffer();
  const final=await sharp({create:{width:1200,height:1800,channels:3,background:'#ee99bb'}}).jpeg().toBuffer();
  const app=createApp({config:{...config,print:settings,allowedOrigins:[],publicTakeawayUrl:'',directories:{photos,uploads:path.join(dir,'uploads')}},editor:{
    upload:async()=> 'https://test.invalid/source.jpg',edit:async()=>`data:image/jpeg;base64,${source.toString('base64')}`,
  }});
  t.after(async()=>{
    await app.locals.postcards.whenIdle();
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
    await fs.rm(dir,{recursive:true,force:true});
  });
  const generated=await request(app).post('/submit').field('style','dramatic-pose')
    .field('portraitContext',JSON.stringify({peopleCount:1,treatment:'blush'})).attach('photo',source,'capture.jpg').expect(200);
  const {photoId,compositionToken}=generated.body.output;
  assert.equal(generated.body.output.printStatus,'awaiting-composition');
  assert.equal(received.length,0,'raw AI artwork must not print');
  await request(app).post(`/api/compositions/${photoId}`).attach('photo',final,'unauthorized.jpg').expect(401);
  await request(app).post(`/api/compositions/${photoId}`).set('Authorization',`Bearer ${compositionToken}`).attach('photo',source,'small.jpg').expect(400);
  assert.equal(received.length,0);
  const save=()=>request(app).post(`/api/compositions/${photoId}`).set('Authorization',`Bearer ${compositionToken}`).attach('photo',final,'composition.jpg');
  await save().expect(200);
  await app.locals.postcards.whenIdle();
  assert.equal(received.length,1);
  assert.equal(received[0].key,`postcard-${photoId}`);
  const bytes=await fs.readFile(received[0].path);
  assert.deepEqual(bytes,await fs.readFile(path.join(photos,`${photoId}-postcard.jpg`)),'upload is the exact finished composition');
  const metadata=await sharp(bytes).metadata();
  assert.deepEqual([metadata.width,metadata.height,metadata.density],[1200,1800,300]);
  const thumbnail = kind => request(app).get(`/api/print-queue/${photoId}/thumbnail/${kind}`);
  const originalThumb = await thumbnail('source').expect('Content-Type', /image\/jpeg/).expect(200);
  const finalThumb = await thumbnail('composition').expect('Content-Type', /image\/jpeg/).expect(200);
  const expectedFinal = await sharp(bytes).rotate().resize({
    width: 160, height: 220, fit: 'inside', withoutEnlargement: true,
  }).jpeg({ quality: 80 }).toBuffer();
  assert.deepEqual(finalThumb.body, expectedFinal);
  assert.notDeepEqual(originalThumb.body, finalThumb.body);
  await thumbnail('missing').expect(404);
  await save().expect(200);await app.locals.postcards.whenIdle();
  assert.equal(received.length,1,'duplicate composition uploads must not print again');
  const status=await request(app).get('/api/status').expect(200);
  assert.equal(status.body.printer.enabled,true);assert.equal(status.body.printer.connected,true);
  assert.equal(status.body.printer.printer,'Test_QW410');assert.equal(status.body.printer.recent[0].status,'dry-run');
  assert.equal(status.body.printer.token,undefined);
  const restarted=createPostcardPrinter({directory:photos,settings,uploadPrint:()=>assert.fail('Must not resubmit after restart')});
  assert.equal(restarted.enqueue(photoId,path.join(photos,`${photoId}-postcard.jpg`)).printJobId,'test-print-job');
});

test('printer failure is recorded without retrying or throwing into the portrait flow',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'lunar-print-failure-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const filename=path.join(dir,'final.jpg');await fs.writeFile(filename,'finished composition');
  let calls=0;
  const printer=createPostcardPrinter({directory:dir,settings:{autoSubmit:true,serverUrl:'http://print.test/print'},uploadPrint:async()=>{calls++;throw new Error('Printer offline');}});
  printer.enqueue('1796064163022-83089f',filename);await printer.whenIdle();
  assert.equal(printer.get('1796064163022-83089f').status,'print-failed');
  assert.equal(printer.get('1796064163022-83089f').error,'Printer offline');
  printer.enqueue('1796064163022-83089f',filename);await printer.whenIdle();assert.equal(calls,1);
  const disabled=createPostcardPrinter({directory:dir,settings:{autoSubmit:false},uploadPrint:()=>assert.fail('Printing disabled')});
  assert.equal(disabled.enqueue('1796064163023-000000',filename).status,'disabled');
  const folder=path.join(dir,'.postcard-print-jobs');
  await fs.writeFile(path.join(folder,'1796064163024-000000.json'),JSON.stringify({photoId:'1796064163024-000000',status:'submitting',createdAt:new Date().toISOString()}));
  const restarted=createPostcardPrinter({directory:dir,settings:{autoSubmit:true,serverUrl:'http://print.test/print'},uploadPrint:()=>assert.fail('Ambiguous submissions must not reprint')});
  assert.equal(restarted.enqueue('1796064163024-000000',filename).status,'print-interrupted');
});

test('status pages through all persisted portrait print jobs',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'lunar-print-history-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true}));
  const photos=path.join(directory,'photos');
  const storage=path.join(photos,'.postcard-print-jobs');
  await fs.mkdir(storage,{recursive:true});
  const jobs=Array.from({length:25},(_,index)=>({
    photoId:`1796521267372-${String(index).padStart(6,'0')}`,
    createdAt:new Date(Date.UTC(2026,11,5,18,0,index)).toISOString(),
    status:'printed',
  }));
  await Promise.all(jobs.map(job=>fs.writeFile(path.join(storage,`${job.photoId}.json`),JSON.stringify(job))));
  const app=createApp({config:{...config,print:{autoSubmit:false,prepareStrips:false},directories:{photos,uploads:path.join(directory,'uploads')}}});
  const readPage=async query=>(await request(app).get('/api/status'+query).expect(200)).body.printer;
  const first=await readPage('');
  const second=await readPage('?printPage=2');
  const last=await readPage('?printPage=99');
  assert.deepEqual(first.pagination,{page:1,pages:3,total:25,pageSize:12});
  assert.equal(second.pagination.page,2);
  assert.equal(last.pagination.page,3);
  assert.deepEqual([first,second,last].flatMap(page=>page.recent.map(job=>job.photoId)),jobs.map(job=>job.photoId).reverse());
  assert.equal((await readPage('?printPage=bad')).pagination.page,1);
  const expanded=await readPage('?printPageSize=40');
  assert.equal(expanded.pagination.pageSize,40);
  assert.equal(expanded.recent.length,25);
  assert.equal((await readPage('?printPageSize=9999')).pagination.pageSize,12);
});
