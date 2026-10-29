import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {Recovery,authorized,validateUserId,validateMediaKey,server} from './recovery.mjs';
test('authentication fails closed for empty, short, malformed and wrong credentials',()=>{
 const token='a'.repeat(48);assert.equal(authorized('Bearer '+token,token),true);
 for(const actual of [undefined,'Bearer','Bearer '+token+'x','Bearer '+'b'.repeat(48)])assert.equal(authorized(actual,token),false);
 assert.equal(authorized('Bearer abc','abc'),false);
});
test('media and user scopes reject traversal and arbitrary namespaces',()=>{
 const id='a'.repeat(24);assert.equal(validateUserId(id),id);assert.equal(validateMediaKey('users/'+id+'/voice/one.mp4'),'users/'+id+'/voice/one.mp4');
 for(const key of ['users/'+id+'/../other','users/'+id+'//file','backups/file','users/foreign/file'])assert.throws(()=>validateMediaKey(key));
 for(const id of ['../other','a'.repeat(23),null])assert.throws(()=>validateUserId(id));
});
test('deletion record is not acknowledged until durable write and matching readback',async()=>{
 const recovery=Object.create(Recovery.prototype);recovery.bucket='test';let body,writes=0;
 recovery.b2={async send(command){if(command.constructor.name==='PutObjectCommand'){writes++;body=command.input.Body;return{};}return{Body:{transformToString:async()=>body}};}};
 await recovery.recordDeletion('b'.repeat(24));assert.equal(writes,1);assert.deepEqual(Object.keys(JSON.parse(body)).sort(),['requestedAt','userId','version']);
 recovery.b2.send=async command=>command.constructor.name==='PutObjectCommand'?{}:{Body:{transformToString:async()=>JSON.stringify({corrupted:true})}};
 await assert.rejects(()=>recovery.recordDeletion('b'.repeat(24)),/ReadAfterWriteMismatch/);
});
test('incomplete generations are never selected or prune committed backups',async()=>{
 const recovery=Object.create(Recovery.prototype);recovery.bucket='test';const deleted=[];
 const ids=['20261029T010000Z-aaaaaaaaaaaa','20261029T020000Z-bbbbbbbbbbbb','20261029T030000Z-cccccccccccc'];
 recovery.list=async(_c,_b,prefix)=>prefix==='eva-recovery/v1/generations/'?[...ids.slice(0,2).map(g=>({Key:prefix+g+'/manifest.json'})),{Key:prefix+ids[2]+'/qdrant.snapshot'}]:[];
 recovery.b2={async send(c){deleted.push(c.input.Key);}};
 assert.deepEqual(await recovery.generations(),[ids[1],ids[0]]);await recovery.prune();assert.deepEqual(deleted,[]);
});
test('HTTP journal never exposes storage errors and rejects unauthenticated requests',async()=>{
 const recovery={token:'a'.repeat(48),async recordDeletion(){throw Error('private-provider-detail');}};
 const app=server(recovery);app.listen(0,'127.0.0.1');await once(app,'listening');
 try{const url='http://127.0.0.1:'+app.address().port+'/deletions';
  const rejected=await fetch(url,{method:'POST',body:'{}'});assert.equal(rejected.status,401);
  const failed=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+recovery.token},body:JSON.stringify({userId:'a'.repeat(24)})});assert.equal(failed.status,503);assert.equal((await failed.text()).includes('private-provider-detail'),false);
 }finally{await new Promise(r=>app.close(r));}
});
test('backup/restore mutual exclusion retains the active operation',async()=>{
 const recovery=Object.create(Recovery.prototype);recovery.busy='backup';await assert.rejects(()=>recovery.exclusive('restore',async()=>{}),/RecoveryBusy/);assert.equal(recovery.busy,'backup');
});
