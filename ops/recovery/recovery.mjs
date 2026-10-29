import http from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { S3Client, ListObjectsV2Command, ListObjectVersionsCommand, GetObjectCommand, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';

const root='eva-recovery/v1/';
const userIdPattern=/^[a-f0-9]{24}$/;
const generationPattern=/^\d{8}T\d{6}Z-[a-f0-9]{12}$/;
const MAX_OBJECT=256*1024*1024,MAX_MEDIA=90_000_000_000;
export function authorized(actual,expected){
 if(!expected||expected.length<32||typeof actual!=='string')return false;
 const a=Buffer.from(actual),b=Buffer.from('Bearer '+expected);
 return a.length===b.length&&timingSafeEqual(a,b);
}
export function validateUserId(value){if(!userIdPattern.test(value||''))throw Error('InvalidUserId');return value;}
export function validateMediaKey(key){if(!/^users\/[a-f0-9]{24}\/[A-Za-z0-9._/-]+$/.test(key)||key.split('/').some(s=>s==='.'||s==='..'||!s))throw Error('InvalidMediaKey');return key;}
function must(e,key){const v=e[key];if(!v?.trim())throw Error('MissingConfiguration:'+key);return v;}
export class Recovery {
 constructor(e=process.env){
  this.bucket=must(e,'B2_BUCKET');this.token=must(e,'RECOVERY_AUTH_TOKEN');
  if(this.token.length<32)throw Error('ShortRecoveryKey');
  const endpoint=must(e,'B2_ENDPOINT');if(new URL(endpoint).protocol!=='https:')throw Error('B2RequiresTls');
  this.b2=new S3Client({endpoint,region:must(e,'B2_REGION'),credentials:{accessKeyId:must(e,'B2_ACCESS_KEY_ID'),secretAccessKey:must(e,'B2_SECRET_ACCESS_KEY')},maxAttempts:3});
  this.source=new S3Client({endpoint:must(e,'SOURCE_S3_ENDPOINT'),region:e.SOURCE_S3_REGION||'us-east-1',forcePathStyle:true,credentials:{accessKeyId:must(e,'SOURCE_S3_ACCESS_KEY_ID'),secretAccessKey:must(e,'SOURCE_S3_SECRET_ACCESS_KEY')},maxAttempts:3});
  this.sourceBucket=must(e,'SOURCE_S3_BUCKET');this.qdrant=must(e,'SOURCE_QDRANT_URL').replace(/\/$/,'');this.qkey=must(e,'SOURCE_QDRANT_API_KEY');this.collection=must(e,'SOURCE_QDRANT_COLLECTION');
  this.maxRetainedBytes=Number(e.B2_MAX_RETAINED_BYTES||90_000_000_000);if(!Number.isSafeInteger(this.maxRetainedBytes)||this.maxRetainedBytes<1024*1024||this.maxRetainedBytes>90_000_000_000)throw Error('InvalidBackupBudget');
  if(!/^[a-zA-Z0-9_-]+$/.test(this.collection)||this.collection.startsWith('eva_recovery_qa_'))throw Error('InvalidSourceCollection');
  this.busy=null;this.lastBackup=null;this.lastRestore=null;
 }
 async list(client,bucket,prefix){let continuation;const objects=[];do{const r=await client.send(new ListObjectsV2Command({Bucket:bucket,Prefix:prefix,ContinuationToken:continuation}));objects.push(...r.Contents||[]);if(objects.length>100000)throw Error('ObjectLimit');continuation=r.IsTruncated?r.NextContinuationToken:undefined;if(r.IsTruncated&&!continuation)throw Error('InvalidPagination');}while(continuation);return objects;}
 async json(key){const r=await this.b2.send(new GetObjectCommand({Bucket:this.bucket,Key:key}));return JSON.parse(await r.Body.transformToString());}
 async putJson(key,data){const body=JSON.stringify(data);await this.b2.send(new PutObjectCommand({Bucket:this.bucket,Key:key,Body:body,ContentType:'application/json'}));if(JSON.stringify(await this.json(key))!==body)throw Error('ReadAfterWriteMismatch');}
 async recordDeletion(id){validateUserId(id);await this.putJson(root+'deletions/'+id+'.json',{version:1,userId:id,requestedAt:new Date().toISOString()});}
 async deletions(){const objects=await this.list(this.b2,this.bucket,root+'deletions/');const ids=[];for(const o of objects){const match=o.Key.match(/^eva-recovery\/v1\/deletions\/([a-f0-9]{24})\.json$/);if(!match)throw Error('UnexpectedDeletionObject');const d=await this.json(o.Key);if(d.version!==1||d.userId!==match[1]||!Number.isFinite(Date.parse(d.requestedAt)))throw Error('InvalidDeletionRecord');ids.push(d.userId);}return ids;}
 async q(path,method='GET',body){const r=await fetch(this.qdrant+path,{method,headers:{'api-key':this.qkey,...(body&&!(body instanceof FormData)?{'Content-Type':'application/json'}:{})},body:body instanceof FormData?body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(180000)});if(!r.ok){await r.body?.cancel();throw Error('QdrantHttp'+r.status);}return r;}
 async qjson(path,method,body){return(await this.q(path,method,body)).json();}
 async fileFromStream(stream,file){let size=0;const hash=createHash('sha256');const bound=new Transform({transform(chunk,_,callback){size+=chunk.length;if(size>MAX_OBJECT)return callback(Error('ObjectTooLarge'));hash.update(chunk);callback(null,chunk);}});await pipeline(stream,bound,createWriteStream(file,{flags:'wx'}));return{bytes:size,sha256:hash.digest('hex')};}
 async b2File(key,file,digest){await this.b2.send(new PutObjectCommand({Bucket:this.bucket,Key:key,Body:createReadStream(file),ContentLength:(await stat(file)).size,Metadata:{sha256:digest.sha256}}));}
 async download(key,file,digest){const r=await this.b2.send(new GetObjectCommand({Bucket:this.bucket,Key:key}));const actual=await this.fileFromStream(r.Body,file);if(actual.bytes!==digest.bytes||actual.sha256!==digest.sha256)throw Error('BackupHashMismatch');}
 async retainedBytes(){let KeyMarker,VersionIdMarker,total=0,count=0;do{const r=await this.b2.send(new ListObjectVersionsCommand({Bucket:this.bucket,KeyMarker,VersionIdMarker}));for(const v of r.Versions||[]){total+=v.Size||0;if(++count>100000)throw Error('VersionLimit');}if(!r.IsTruncated)break;KeyMarker=r.NextKeyMarker;VersionIdMarker=r.NextVersionIdMarker;if(!KeyMarker)throw Error('InvalidVersionPagination');}while(true);return total;}
 async exclusive(kind,job){if(this.busy)throw Error('RecoveryBusy');this.busy=kind;try{return await job();}finally{this.busy=null;}}
 async backup(){return this.exclusive('backup',async()=>{
  const generation=new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z/,'Z')+'-'+randomBytes(6).toString('hex'),prefix=root+'generations/'+generation+'/';
  const temp=await mkdtemp(join(tmpdir(),'eva-recovery-'));let snapshot,committed=false;
  const manifest={version:1,generation,createdAt:new Date().toISOString(),media:[],mediaBytes:0,collection:this.collection};
  try{
   const deleted=new Set(await this.deletions());
   const objects=await this.list(this.source,this.sourceBucket,'users/');
   const mediaBytes=objects.reduce((n,o)=>n+(o.Size||0),0);
   if(mediaBytes>MAX_MEDIA||(await this.retainedBytes())+mediaBytes+MAX_OBJECT+10*1024*1024>this.maxRetainedBytes)throw Error('RetainedStorageBudgetLimit');
   for(const [index,o]of objects.entries()){
    validateMediaKey(o.Key);if(deleted.has(o.Key.split('/')[1]))continue;
    const file=join(temp,'media-'+index);let response;
    try{response=await this.source.send(new GetObjectCommand({Bucket:this.sourceBucket,Key:o.Key}));}catch(e){if(e.$metadata?.httpStatusCode===404)continue;throw e;}
    const digest=await this.fileFromStream(response.Body,file);const key=prefix+'media/'+o.Key;
    await this.b2File(key,file,digest);manifest.media.push({sourceKey:o.Key,key,contentType:response.ContentType||'application/octet-stream',...digest});manifest.mediaBytes+=digest.bytes;await rm(file);
   }
   const base='/collections/'+encodeURIComponent(this.collection);
   const version=await this.qjson('/');manifest.qdrantVersion=version.version;
   manifest.pointsBefore=(await this.qjson(base)).result.points_count;
   snapshot=(await this.qjson(base+'/snapshots','POST')).result.name;
   if(!/^[a-zA-Z0-9_.-]+\.snapshot$/.test(snapshot))throw Error('UnexpectedSnapshotName');
   const response=await this.q(base+'/snapshots/'+snapshot),file=join(temp,'qdrant.snapshot');
   const digest=await this.fileFromStream(Readable.fromWeb(response.body),file);
   manifest.snapshot={key:prefix+'qdrant.snapshot',...digest};await this.b2File(manifest.snapshot.key,file,digest);
   manifest.pointsAfter=(await this.qjson(base)).result.points_count;
   await this.download(manifest.snapshot.key,join(temp,'verified.snapshot'),manifest.snapshot);
   // A generation is committed only after its snapshot has passed a B2 readback.
   await this.putJson(prefix+'manifest.json',manifest);
   committed=true;
   await this.prune();this.lastBackup={completedAt:new Date().toISOString(),generation,mediaObjects:manifest.media.length,mediaBytes:manifest.mediaBytes,snapshotBytes:digest.bytes,verified:true};return this.lastBackup;
  }catch(error){
   // Remove only this failed generation. Never prune prior successful backups on failure.
   if(!committed)for(const o of await this.list(this.b2,this.bucket,prefix)){if(!o.Key.startsWith(prefix))throw Error('CleanupScope');await this.b2.send(new DeleteObjectCommand({Bucket:this.bucket,Key:o.Key}));}
   throw error;
  }finally{
   if(snapshot&&/^[a-zA-Z0-9_.-]+\.snapshot$/.test(snapshot))await this.q('/collections/'+this.collection+'/snapshots/'+snapshot,'DELETE').catch(()=>{});
   await rm(temp,{recursive:true,force:true});
  }
 });}
 async generations(){const all=await this.list(this.b2,this.bucket,root+'generations/');return all.filter(o=>/^eva-recovery\/v1\/generations\/[0-9TZ-]+[a-f0-9]{12}\/manifest\.json$/.test(o.Key)).map(o=>o.Key.split('/')[3]).filter(g=>generationPattern.test(g)).sort().reverse();}
 async prune(){const generations=await this.generations();for(const g of generations.slice(2)){const prefix=root+'generations/'+g+'/';for(const o of await this.list(this.b2,this.bucket,prefix)){if(!o.Key.startsWith(prefix))throw Error('PruneScope');await this.b2.send(new DeleteObjectCommand({Bucket:this.bucket,Key:o.Key}));}}}
 async restoreCheck(){return this.exclusive('restore',async()=>{
  const generation=(await this.generations())[0];if(!generation)throw Error('NoCommittedBackup');
  const prefix=root+'generations/'+generation+'/',m=await this.json(prefix+'manifest.json');
  if(m.version!==1||m.generation!==generation||m.collection!==this.collection||m.snapshot.key!==prefix+'qdrant.snapshot'||!Array.isArray(m.media))throw Error('InvalidManifest');
  if(m.media.reduce((n,v)=>n+v.bytes,0)+m.snapshot.bytes>650_000_000)throw Error('RestoreRequiresDownloadBudgetReview');
  const temp=await mkdtemp(join(tmpdir(),'eva-restore-')),clone='eva_recovery_qa_'+randomBytes(10).toString('hex');let cloneAttempted=false,mediaVerified=0;const restoredKeys=[];
  try{
   const deleted=await this.deletions();
   for(const [index,entry]of m.media.entries()){
    validateMediaKey(entry.sourceKey);if(entry.key!==prefix+'media/'+entry.sourceKey)throw Error('InvalidMediaBackupKey');if(deleted.includes(entry.sourceKey.split('/')[1]))continue;
    const file=join(temp,'media-'+index);await this.download(entry.key,file,entry);
    const target='recovery-qa/'+clone+'/'+entry.sourceKey;restoredKeys.push(target);
    await this.source.send(new PutObjectCommand({Bucket:this.sourceBucket,Key:target,Body:createReadStream(file),ContentLength:entry.bytes,ContentType:entry.contentType}));
    const r=await this.source.send(new GetObjectCommand({Bucket:this.sourceBucket,Key:target}));const actual=await this.fileFromStream(r.Body,file+'-readback');
    if(actual.sha256!==entry.sha256||actual.bytes!==entry.bytes)throw Error('RestoredMediaHashMismatch');mediaVerified++;await rm(file);await rm(file+'-readback');
   }
   const snapshot=join(temp,'qdrant.snapshot');await this.download(m.snapshot.key,snapshot,m.snapshot);
   if(!/^eva_recovery_qa_[a-f0-9]{20}$/.test(clone)||clone===this.collection)throw Error('UnsafeRestoreCollection');
   const form=new FormData();form.set('snapshot',new Blob([await readFile(snapshot)]),'backup.snapshot');cloneAttempted=true;
   await this.qjson('/collections/'+clone+'/snapshots/upload?priority=snapshot&wait=true','POST',form);
   const before=(await this.qjson('/collections/'+clone)).result.points_count;
   if(m.pointsBefore===m.pointsAfter&&before!==m.pointsAfter)throw Error('RestoredPointCountMismatch');
   let syntheticDeletedPointAdded=false;
   if(deleted.length&&before>0){
    const first=(await this.qjson('/collections/'+clone+'/points/scroll','POST',{limit:1,with_payload:false,with_vector:true})).result.points[0];
    if(!first?.vector)throw Error('MissingRecoveryTestVector');
    await this.qjson('/collections/'+clone+'/points?wait=true','PUT',{points:[{id:randomUUID(),vector:first.vector,payload:{user_id:deleted[0],agent_id:'eva_user_profile',data:'Synthetic deleted-account recovery marker'}}]});
    syntheticDeletedPointAdded=true;
   }
   const deletedPointsBeforeReplay=deleted.length?(await this.qjson('/collections/'+clone+'/points/count','POST',{filter:{must:[{key:'user_id',match:{any:deleted}}]},exact:true})).result.count:0;
   if(syntheticDeletedPointAdded&&deletedPointsBeforeReplay<1)throw Error('DeletionReplayFixtureMissing');
   if(deleted.length)await this.qjson('/collections/'+clone+'/points/delete?wait=true','POST',{filter:{must:[{key:'user_id',match:{any:deleted}}]}});
   const deletedRemaining=deleted.length?(await this.qjson('/collections/'+clone+'/points/count','POST',{filter:{must:[{key:'user_id',match:{any:deleted}}]},exact:true})).result.count:0;
   if(deletedRemaining!==0)throw Error('DeletedMemoriesRestored');
   this.lastRestore={completedAt:new Date().toISOString(),generation,mediaObjectsVerified:mediaVerified,snapshotHashVerified:true,restoredPointsBeforeDeletionReplay:before,syntheticDeletedPointAdded,deletedPointsBeforeReplay,deletionRecordsReplayed:deleted.length,deletedUserPointsRemaining:0,isolatedCollection:true,productionCollectionsModified:false};
  }finally{
   const cleanup=[];
   if(cloneAttempted)cleanup.push(this.q('/collections/'+clone,'DELETE'));
   for(const key of restoredKeys){if(!key.startsWith('recovery-qa/'+clone+'/'))throw Error('CleanupScope');cleanup.push(this.source.send(new DeleteObjectCommand({Bucket:this.sourceBucket,Key:key})));}
   const results=await Promise.allSettled(cleanup);await rm(temp,{recursive:true,force:true});if(results.some(r=>r.status==='rejected')){this.lastRestore=null;throw Error('RestoreCleanupIncomplete');}
  }
  this.lastRestore.temporaryDataRemoved=true;return this.lastRestore;
 });}
}
async function body(req){let data='';for await(const c of req){data+=c;if(data.length>1024)throw Error('BodyTooLarge');}return JSON.parse(data||'{}');}
export function server(recovery){return http.createServer(async(req,res)=>{
 const reply=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
 if(req.method==='GET'&&req.url==='/health')return reply(200,{healthy:true,service:'eva-private-recovery'});
 if(!authorized(req.headers.authorization,recovery.token))return reply(401,{error:'Unauthorized'});
 try{
  if(req.method==='GET'&&req.url==='/status')return reply(200,{busy:recovery.busy,lastBackup:recovery.lastBackup,lastRestore:recovery.lastRestore,lastRun:recovery.lastRun});
  if(req.method==='GET'&&req.url==='/deletions')return reply(200,{userIds:await recovery.deletions()});
  if(req.method==='GET'&&req.url==='/mongo-archive/core'){
   const archives=(await recovery.list(recovery.b2,recovery.bucket,'')).filter(o=>o.Key.includes('139rmmwsi9oqc5cfpmzbfwuh')&&!o.Key.startsWith(root)).sort((a,b)=>new Date(b.LastModified)-new Date(a.LastModified));
   const latest=archives[0];if(!latest||latest.Size>650_000_000)throw Error('RestoreArchiveUnavailable');
   const file=await recovery.b2.send(new GetObjectCommand({Bucket:recovery.bucket,Key:latest.Key}));
   res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store','Content-Length':String(latest.Size)});await pipeline(file.Body,res);return;
  }
  if(req.method==='POST'&&req.url==='/deletions'){const b=await body(req);validateUserId(b.userId);await recovery.recordDeletion(b.userId);return reply(200,{recorded:true});}
  if(req.method==='POST'&&['/backup','/restore-check'].includes(req.url)){
   if(recovery.busy)return reply(409,{error:'RecoveryBusy'});
   const kind=req.url==='/backup'?'backup':'restoreCheck';
   // Operations run inside the container; API callers poll status without long HTTP waits.
   const runId=randomBytes(16).toString('hex');recovery.lastRun={runId,kind,status:'running'};
   recovery[kind]().then(result=>{recovery.lastRun={runId,kind,status:'success',result};console.log(JSON.stringify({operation:kind,result}));}).catch(error=>{const reason=/^[A-Za-z0-9]{1,80}$/.test(error.message||'')?error.message:'RecoveryOperationFailed';recovery.lastRun={runId,kind,status:'failed',reason};console.error(JSON.stringify({operation:kind,failed:true,reason}));});
   return reply(202,{started:true,runId});
  }
  return reply(404,{error:'NotFound'});
 }catch{if(res.headersSent){res.destroy();return;}reply(503,{error:'RecoveryOperationFailed'});}
});}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  if(process.argv[2]==='--record-deletion'){
   const id=validateUserId(process.argv[3]);const response=await fetch('http://127.0.0.1:'+Number(process.env.PORT||3000)+'/deletions',{method:'POST',headers:{Authorization:'Bearer '+must(process.env,'RECOVERY_AUTH_TOKEN'),'Content-Type':'application/json'},body:JSON.stringify({userId:id}),signal:AbortSignal.timeout(30000)});
   if(!response.ok||(await response.json()).recorded!==true)throw Error('JournalNotConfirmed');console.log(JSON.stringify({recordedDeletion:true}));
  }else if(['--backup','--restore-check'].includes(process.argv[2])){
   const headers={Authorization:'Bearer '+must(process.env,'RECOVERY_AUTH_TOKEN')},base='http://127.0.0.1:'+Number(process.env.PORT||3000);
   const start=await fetch(base+(process.argv[2]==='--backup'?'/backup':'/restore-check'),{method:'POST',headers,signal:AbortSignal.timeout(15000)});
   if(start.status!==202)throw Error('JobNotStarted');const {runId}=await start.json();let done=false;
   for(let i=0;i<900;i++){
    await new Promise(r=>setTimeout(r,2000));const response=await fetch(base+'/status',{headers,signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw Error('StatusUnavailable');const s=await response.json();if(s.lastRun?.runId!==runId)throw Error('RunChanged');
    if(s.lastRun.status==='failed'){console.log(JSON.stringify(s.lastRun));throw Error('JobFailed');}if(s.lastRun.status==='success'){console.log(JSON.stringify(s.lastRun));done=true;break;}
   }
   if(!done)throw Error('JobTimedOut');
  }else{const r=new Recovery();server(r).listen(Number(process.env.PORT||3000),'0.0.0.0');}
 }
 catch{console.error('Recovery configuration invalid; values withheld');process.exitCode=1;}
}
