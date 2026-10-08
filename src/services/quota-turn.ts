import type { FastifyBaseLogger } from "fastify";
import { consumeMessageQuota, releaseMessageQuota, type MessageQuotaOverview } from "./message-quota.js";

export async function withMessageQuota<T>(
  userId: string,
  log: FastifyBaseLogger,
  work: (usage: MessageQuotaOverview, onRollback: (cleanup: () => Promise<unknown>) => void) => Promise<T>
): Promise<T> {
  const usage = await consumeMessageQuota(userId);
  const cleanups: Array<() => Promise<unknown>> = [];
  try {
    return await work(usage, cleanup => cleanups.push(cleanup));
  } catch (error) {
    for (const cleanup of cleanups.reverse()) {
      await Promise.resolve().then(cleanup).catch((err: unknown) => log.error({ err }, "Failed to clean up an incomplete chat turn"));
    }
    await releaseMessageQuota(userId, usage).catch((err: unknown) => {
      log.error({ err, userId }, "Failed to restore quota; reconciliation required");
    });
    throw error;
  }
}
