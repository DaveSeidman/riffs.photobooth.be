import fs from 'node:fs';
import path from 'node:path';
import {sendToPrintServer} from './printUtils.js';
import {logEvent} from './logger.js';

const states={queued:'print-queued',submitting:'print-queued',submitted:'print-queued',printing:'printing',held:'print-held',stopped:'print-stopped',printed:'printed',cancelled:'print-cancelled',failed:'print-failed',interrupted:'print-interrupted','dry-run':'dry-run'};
const active=new Set(['print-queued','printing','print-held','print-stopped']);

export function createPostcardPrinter({directory,settings={},uploadPrint=sendToPrintServer,fetchStatus=fetch}) {
  const enabled=Boolean(settings.autoSubmit&&settings.serverUrl);
  const storage=path.join(directory,'.postcard-print-jobs');
  fs.mkdirSync(storage,{recursive:true});
  const jobs=new Map(),tasks=new Map();let remote,error,refreshing;
  const save=(job,status,details={})=>{
    Object.assign(job,details,{status,updatedAt:new Date().toISOString()});
    const file=path.join(storage,`${job.photoId}.json`);
    fs.writeFileSync(file+'.tmp',JSON.stringify(job,null,2));fs.renameSync(file+'.tmp',file);
    jobs.set(job.photoId,job);
    logEvent(`postcard.${status}`,{photoId:job.photoId,printJobId:job.printJobId,error:job.error});
    return job;
  };
  for(const name of fs.readdirSync(storage).filter(name=>name.endsWith('.json'))){
    const job=JSON.parse(fs.readFileSync(path.join(storage,name),'utf8'));
    jobs.set(job.photoId,job);
    if(job.status==='submitting')save(job,'print-interrupted',{error:'Backend restarted during print submission. Check the print queue before retrying.'});
  }
  const request=async route=>{
    const url=new URL(settings.serverUrl);
    url.pathname=url.pathname.replace(/\/print\/?$/,'')+route;url.search='';url.hash='';
    const response=await fetchStatus(url,{headers:settings.token?{Authorization:`Bearer ${settings.token}`}:{},signal:AbortSignal.timeout(4500)});
    if(!response.ok)throw new Error(`Printer service unavailable (${response.status}).`);
    return response.json();
  };
  return {
    enabled,
    enqueue(photoId,filename){
      if(!enabled)return {status:'disabled'};
      if(jobs.has(photoId))return jobs.get(photoId);
      const job=save({photoId,createdAt:new Date().toISOString(),proofUrl:`/photos/${photoId}-postcard.jpg`},'submitting');
      const task=(async()=>{
        try {
          // Keep the exact finished composition immutable while it is uploaded.
          const snapshot=path.join(storage,`${photoId}.jpg`);
          await fs.promises.copyFile(filename,snapshot);
          const result=await uploadPrint(snapshot,settings.serverUrl,{token:settings.token,jobKey:`postcard-${photoId}`});
          if(!result.jobId)throw new Error('The printer service did not return a job ID.');
          save(job,result.dryRun?'dry-run':'print-queued',{printJobId:result.jobId,error:null});
        }catch(error){save(job,'print-failed',{error:error.message});}
        finally{tasks.delete(photoId);}
      })();
      tasks.set(photoId,task);
      return job;
    },
    async refresh(){
      if(!enabled)return;
      if(refreshing)return refreshing;
      refreshing=(async()=>{
        try {
          remote=await request('/status');error=null;
          await Promise.all([...jobs.values()].filter(job=>job.printJobId&&active.has(job.status)).map(async job=>{
            const status=remote.jobs?.find(item=>item.id===job.printJobId)||await request(`/jobs/${encodeURIComponent(job.printJobId)}`);
            if(status.trackingError)throw new Error(status.trackingError);
            if(states[status.status]&&states[status.status]!==job.status)save(job,states[status.status],{error:status.error||null,printedAt:status.completedAt});
          }));
        }catch(failure){error=failure.message;}
        finally{refreshing=null;}
      })();
      return refreshing;
    },
    get:photoId=>jobs.get(photoId),
    proofPath:photoId=>jobs.has(photoId)?path.join(storage,`${photoId}.jpg`):null,
    whenIdle:()=>Promise.all([...tasks.values()]),
    snapshot(requestedPage=1,requestedPageSize=12){
      const pageSize=[20,40,80].includes(requestedPageSize)?requestedPageSize:12;
      const sorted=[...jobs.values()].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.photoId.localeCompare(a.photoId));
      const total=sorted.length;
      const pages=Math.max(1,Math.ceil(total/pageSize));
      const page=Number.isSafeInteger(requestedPage)?Math.max(1,Math.min(requestedPage,pages)):1;
      const offset=(page-1)*pageSize;
      return {
        enabled,connected:enabled?Boolean(remote&&!error):null,printer:remote?.printer||null,dryRun:remote?.dryRun??null,
        queued:remote&&!error?remote.queued:null,printing:remote&&!error?remote.printing:null,
        message:!enabled?'Automatic printing is disabled.':error||'Finished 4×6 portraits are sent automatically to the printer service.',
        recent:sorted.slice(offset,offset+pageSize),
        pagination:{page,pages,total,pageSize},
      };
    },
  };
}
