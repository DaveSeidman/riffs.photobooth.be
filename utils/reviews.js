import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { takeawayShareUrl } from './photoShareUrl.js';
const feedbackIssues = new Set(['people-added','people-missing','likeness-changed','visual-artifact','other']);

export const validPhotoId=id=>/^\d{13}-[a-f0-9]{6}$/.test(id);
export function createReviewStore(photos) {
  const directory=path.join(path.dirname(photos),'reviews');fs.mkdirSync(directory,{recursive:true});
  const file=id=>path.join(directory,`${id}.json`);
  const write=record=>{const target=file(record.id);fs.writeFileSync(`${target}.tmp`,JSON.stringify(record,null,2));fs.renameSync(`${target}.tmp`,target);return record;};
  const get=id=>{
    if(!validPhotoId(id)) return null;
    if(fs.existsSync(file(id))) return JSON.parse(fs.readFileSync(file(id),'utf8'));
    if(fs.existsSync(path.join(photos,`${id}.jpg`))) return {id,status:'completed',legacy:true,prompt:null,createdAt:new Date(Number(id.split('-')[0])).toISOString(),hasSource:fs.existsSync(path.join(photos,`${id}-source.jpg`)),rating:null};
    return null;
  };
  return {
    get,
    revision() {
      // Records are atomically replaced, and legacy captures live in the photos directory.
      return [directory, photos].map(dir => fs.statSync(dir, {bigint:true}).mtimeNs).join('-');
    },
    start(record,input,reference) {
      fs.writeFileSync(path.join(directory,`${record.id}-input.jpg`),input);
      if(reference) fs.writeFileSync(path.join(directory,`${record.id}-reference.jpg`),reference);
      return write({...record,status:'processing',legacy:false,hasSource:true,hasReference:Boolean(reference),createdAt:new Date().toISOString(),inputSha256:crypto.createHash('sha256').update(input).digest('hex'),referenceSha256:reference?crypto.createHash('sha256').update(reference).digest('hex'):null,rating:null});
    },
    finish(id,status,details={}) {const record=get(id);if(record&&!record.legacy)write({...record,...details,status,finishedAt:new Date().toISOString()});},
    list() {
      const ids=new Set(fs.readdirSync(directory).filter(n=>/^\d{13}-[a-f0-9]{6}\.json$/.test(n)).map(n=>n.slice(0,-5)));
      fs.readdirSync(photos).filter(n=>/^\d{13}-[a-f0-9]{6}\.jpg$/.test(n)).forEach(n=>ids.add(n.slice(0,-4)));
      return [...ids].sort().reverse().map(get);
    },
    rate(id,rating) {
      const record=get(id);if(!record)return null;
      if(!rating || typeof rating!=='object') throw Object.assign(new Error('Invalid review rating.'),{status:400});
      if(!['','clearly-me','mostly-me','not-me'].includes(rating.likeness??'') || !['','correct','minor-issues','wrong'].includes(rating.bottle??'') || !Number.isInteger(rating.quality) || rating.quality<0 || rating.quality>5 || typeof rating.notes!=='string' || rating.notes.length>4000 || !Array.isArray(rating.issues) || rating.issues.some(x=>!['face-shape','eyes','nose','lips','age','skin','hair','missing-person'].includes(x))) throw Object.assign(new Error('Invalid review rating.'),{status:400});
      return write({...record,rating:{likeness:rating.likeness||'',bottle:rating.bottle||'',quality:rating.quality,notes:rating.notes,issues:[...new Set(rating.issues)],updatedAt:new Date().toISOString()}});
    },
    addFeedback(id, submission) {
      const record=get(id);
      if(!record)return null;
      const {submissionId,issues,notes}=submission??{};
      if(typeof submissionId!=='string' || !/^[a-f0-9-]{36}$/.test(submissionId) ||
        !Array.isArray(issues) || issues.length>feedbackIssues.size || issues.some(issue=>!feedbackIssues.has(issue)) ||
        typeof notes!=='string' || notes.length>1000 || (!issues.length&&!notes.trim()) ||
        (issues.includes('other')&&!notes.trim())) {
        throw Object.assign(new Error('Choose an issue or add a short note. Describe anything marked Other.'),{status:400});
      }
      const feedback=record.feedback??[];
      if(feedback.some(item=>item.submissionId===submissionId))return record;
      return write({...record,feedback:[...feedback,{submissionId,issues:[...new Set(issues)],notes:notes.trim(),receivedAt:new Date().toISOString()}]});
    },
    verdict(id,value) {
      if (!['','approved','rejected'].includes(value)) throw Object.assign(new Error('Choose approved or rejected.'),{status:400});
      const record=get(id);if(!record)return null;
      return write({...record,verdict:value,verdictUpdatedAt:new Date().toISOString()});
    },
    asset(id,kind) {
      const record=get(id);if(!record)return null;
      if(kind==='input')return record.legacy?(record.hasSource?path.join(photos,`${id}-source.jpg`):null):path.join(directory,`${id}-input.jpg`);
      if(kind==='reference'&&record.hasReference)return path.join(directory,`${id}-reference.jpg`);
      if(kind==='composition' && record.compositionVersion)return path.join(photos,`${id}-postcard.jpg`);
      if(kind==='output')return path.join(photos,`${id}.jpg`);
      return null;
    },
  };
}
export function mountReviews(app,store,token,publicOrigin,publicTakeawayUrl) {
  app.use('/api/reviews',(req,res,next)=>{
    res.setHeader('Cache-Control','no-store');
    if(!token)return res.status(503).json({message:'Review access is not configured.'});
    const supplied=Buffer.from(req.get('authorization')||'');const expected=Buffer.from(`Bearer ${token}`);
    if(supplied.length!==expected.length || !crypto.timingSafeEqual(supplied,expected))return res.status(401).json({message:'Enter the review access code.'});
    next();
  });
  app.get('/api/reviews',(req,res)=>{
    const revision = store.revision();
    if (req.query.since === revision) return res.sendStatus(204);
    res.json({reviews:store.list(), revision});
  });
  app.get('/api/reviews/preview/:treatment', (req,res)=>{
    const {treatment} = req.params;
    if (!['blush','pulse'].includes(treatment)) return res.sendStatus(404);
    const available = store.list().filter(record =>
      record.status === 'completed' && !record.compositionPending && record.portraitContext?.treatment === treatment);
    // Prefer a reviewed bottle. Within each group the list is newest first.
    available.sort((a,b) => Number(b.rating?.bottle === 'correct') - Number(a.rating?.bottle === 'correct'));
    const record = available.find(({id}) => ['input','output'].every(kind =>
      fs.existsSync(store.asset(id,kind))));
    if (!record) return res.status(404).json({message:`No completed ${treatment} portrait pair is available yet.`});
    const {id} = record;
    res.json({id, compositionVersion:record.compositionVersion, shareUrl:takeawayShareUrl(req,id,publicOrigin,publicTakeawayUrl)});
  });
  app.get('/api/reviews/:id/assets/:kind',async(req,res,next)=>{
    const asset=store.asset(req.params.id,req.params.kind);
    if(!asset || !fs.existsSync(asset))return res.status(404).json({message:'Image unavailable.'});
    if(req.query.thumbnail==='1') {
      try {
        const thumbnail=await sharp(asset).rotate().resize({width:360,height:540,fit:'inside',withoutEnlargement:true}).jpeg({quality:76}).toBuffer();
        return res.type('jpeg').send(thumbnail);
      } catch(error) {return next(error);}
    }
    res.sendFile(path.resolve(asset));
  });
  app.post('/api/reviews/:id/feedback',(req,res,next)=>{
    try {
      const record=store.addFeedback(req.params.id,req.body);
      if(!record)return res.status(404).json({message:'Generation not found.'});
      res.json(record);
    } catch(error) {next(error);}
  });
  app.put('/api/reviews/:id/verdict',(req,res,next)=>{
    try {const record=store.verdict(req.params.id,req.body?.verdict);if(!record)return res.status(404).json({message:'Generation not found.'});res.json(record);}
    catch(error){next(error);}
  });
  app.put('/api/reviews/:id/rating',(req,res,next)=>{
    try {const record=store.rate(req.params.id,req.body);if(!record)return res.status(404).json({message:'Generation not found.'});res.json(record);}
    catch(error){next(error);}
  });
}
