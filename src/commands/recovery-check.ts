import { env } from '../config/index.js';

async function check(): Promise<void> {
  if (!env.RECOVERY_DELETION_JOURNAL_REQUIRED || !env.RECOVERY_SERVICE_URL || env.RECOVERY_SERVICE_KEY.length < 32) throw Error('RecoveryNotConfigured');
  const base=env.RECOVERY_SERVICE_URL.replace(/\/$/,'');
  const unauthorized=await fetch(base+'/deletions',{redirect:'error',signal:AbortSignal.timeout(15000)});
  await unauthorized.body?.cancel();if(unauthorized.status!==401)throw Error('RecoveryAuthenticationFailure');
  const response=await fetch(base+'/deletions',{headers:{Authorization:'Bearer '+env.RECOVERY_SERVICE_KEY},redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!response.ok){await response.body?.cancel();throw Error('RecoveryUnavailable');}
  const data=await response.json() as {userIds?:string[]};
  if(!Array.isArray(data.userIds)||data.userIds.some(v=>!/^[a-f0-9]{24}$/.test(v)))throw Error('InvalidRecoveryJournal');
  console.log(JSON.stringify({recoveryRuntimeCheck:true,journalingRequired:true,unauthorizedStatus:401,authenticatedStatus:200,durableDeletionRecords:data.userIds.length,verifiedQaDeletionPresent:data.userIds.includes('6ae032c46be2fc71c1eae91e')}));
}
check().catch(()=>{console.error('Private recovery runtime check failed; secrets withheld');process.exitCode=1;});
