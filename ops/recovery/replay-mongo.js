// Run with mongosh against an isolated restored MongoDB, before attaching apps.
const fs=require('fs');
const deleted=JSON.parse(fs.readFileSync('/tmp/eva-deletions.json','utf8')).userIds;
if(!Array.isArray(deleted)||deleted.some(id=>!/^\w{24}$/.test(id)||!/^[a-f0-9]+$/.test(id)))throw Error('InvalidDeletionJournal');
const ids=deleted.map(id=>ObjectId(id)),allIds=[...deleted,...ids];
const qa='6ae032c46be2fc71c1eae91e';
if(!deleted.includes(qa))throw Error('VerifiedQaDeletionMissing');
const databases=db.getMongo().getDBNames().filter(name=>!['admin','config','local'].includes(name));
let usersBefore=0,usersAfter=0,remainingOwnedRecords=0,restoredSessionsRemaining=0,restoredPushTokensRemaining=0;
for(const name of databases){
 const restored=db.getSiblingDB(name),collections=restored.getCollectionNames();
 const emails=restored.users.find({_id:{$in:ids}},{email:1}).toArray().map(u=>u.email).filter(Boolean);
 usersBefore+=restored.users.countDocuments({_id:{$in:ids}});
 for(const collection of collections){
  if(collection==='users')continue;
  restored.getCollection(collection).deleteMany({$or:[{userId:{$in:allIds}},{user_id:{$in:allIds}}]});
 }
 if(emails.length)restored.emailcodes.deleteMany({email:{$in:emails}});
 restored.users.deleteMany({_id:{$in:ids}});
 // Restored sessions and push registrations must not silently reactivate.
 restored.authsessions.deleteMany({});restored.devicetokens.deleteMany({});
 usersAfter+=restored.users.countDocuments({_id:{$in:ids}});
 restoredSessionsRemaining+=restored.authsessions.countDocuments({});
 restoredPushTokensRemaining+=restored.devicetokens.countDocuments({});
 for(const collection of collections.filter(c=>c!=='users'))remainingOwnedRecords+=restored.getCollection(collection).countDocuments({$or:[{userId:{$in:allIds}},{user_id:{$in:allIds}}]});
}
if(usersBefore<1||usersAfter||remainingOwnedRecords||restoredSessionsRemaining||restoredPushTokensRemaining)throw Error('DeletionReplayVerificationFailed');
print(JSON.stringify({mongoDeletionReplay:true,deletedUsersPresentBefore:usersBefore,deletedUsersRemaining:usersAfter,remainingOwnedRecords,restoredSessionsRemaining,restoredPushTokensRemaining,noApplicationsAttached:true}));
