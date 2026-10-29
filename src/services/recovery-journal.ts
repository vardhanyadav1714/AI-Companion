import { env } from '../config/index.js';
import { AppError } from '../errors/app-error.js';

/** Persist deletion intent independently before an old backup can resurrect it. */
export async function recordDeletionForRecovery(userId: string): Promise<void> {
  if (!env.RECOVERY_DELETION_JOURNAL_REQUIRED) return;
  if (!/^[a-f0-9]{24}$/.test(userId) || !env.RECOVERY_SERVICE_URL || env.RECOVERY_SERVICE_KEY.length < 32) {
    throw AppError.serviceUnavailable('Account deletion recovery protection is unavailable. Please try again later.');
  }
  try {
    const response = await fetch(env.RECOVERY_SERVICE_URL.replace(/\/$/, '') + '/deletions', {
      method: 'POST', headers: { Authorization: 'Bearer ' + env.RECOVERY_SERVICE_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId }), redirect: 'error', signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) { await response.body?.cancel(); throw Error('JournalUnavailable'); }
    const result = await response.json() as { recorded?: boolean };
    if (result.recorded !== true) throw Error('JournalNotConfirmed');
  } catch {
    throw AppError.serviceUnavailable('Could not complete account deletion recovery protection. Please try again later.');
  }
}
