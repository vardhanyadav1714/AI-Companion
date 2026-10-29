import { beforeEach, afterEach, expect, it, vi } from 'vitest';
const config=vi.hoisted(()=>({RECOVERY_DELETION_JOURNAL_REQUIRED:true,RECOVERY_SERVICE_URL:'http://private-recovery:3000',RECOVERY_SERVICE_KEY:'x'.repeat(48)}));
vi.mock('../config/index.js',()=>({env:config}));
import { recordDeletionForRecovery } from './recovery-journal.js';
const fetchMock=vi.fn();
beforeEach(()=>{vi.resetAllMocks();config.RECOVERY_DELETION_JOURNAL_REQUIRED=true;config.RECOVERY_SERVICE_KEY='x'.repeat(48);vi.stubGlobal('fetch',fetchMock);});
afterEach(()=>vi.unstubAllGlobals());
it('records only the deletion user ID and requires a positive durable acknowledgement',async()=>{
 fetchMock.mockResolvedValue(Response.json({recorded:true}));await recordDeletionForRecovery('a'.repeat(24));
 const [url,request]=fetchMock.mock.calls[0]!;expect(url).toBe('http://private-recovery:3000/deletions');expect(JSON.parse(request.body)).toEqual({userId:'a'.repeat(24)});expect(request.redirect).toBe('error');expect(request.headers.Authorization).toBe('Bearer '+config.RECOVERY_SERVICE_KEY);
});
it.each([()=>Response.json({recorded:false}),()=>new Response('private-provider-error',{status:503}),()=>Response.json({})])('fails closed when durable recording is not confirmed',async(response)=>{
 fetchMock.mockResolvedValue(response());await expect(recordDeletionForRecovery('a'.repeat(24))).rejects.toMatchObject({statusCode:503});
});
it('does not leak raw transport errors',async()=>{
 fetchMock.mockRejectedValue(Error('private-provider-secret'));await expect(recordDeletionForRecovery('a'.repeat(24))).rejects.toThrow('Could not complete account deletion recovery protection');
});
it('rejects missing credentials or invalid IDs without a network call',async()=>{
 await expect(recordDeletionForRecovery('../wrong')).rejects.toMatchObject({statusCode:503});config.RECOVERY_SERVICE_KEY='';await expect(recordDeletionForRecovery('a'.repeat(24))).rejects.toMatchObject({statusCode:503});expect(fetchMock).not.toHaveBeenCalled();
});
it('supports the migration period before independent journaling is enabled',async()=>{
 config.RECOVERY_DELETION_JOURNAL_REQUIRED=false;await recordDeletionForRecovery('a'.repeat(24));expect(fetchMock).not.toHaveBeenCalled();
});
