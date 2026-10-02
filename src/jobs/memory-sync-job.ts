import type { FastifyBaseLogger } from "fastify";

import { env } from "../config/index.js";
import { UserProfileModel } from "../models/user-profile.model.js";
import { isMemoryServiceConfigured, syncProfileMemory, syncPendingChatMemories } from "../services/companion-memory.js";

const SYNC_INTERVAL_MS = 60_000;

/**
 * Periodically pushes unsynced profile facts and chat memories to the
 * external memory service. Skipped entirely when the memory service is not
 * configured, so the timer never queries MongoDB for work it cannot do.
 */
export function startMemorySyncJob(log: FastifyBaseLogger): () => void {
  if (!env.MEMORY_ENABLED || !isMemoryServiceConfigured()) {
    log.info("Memory sync job skipped: memory service not configured");
    return () => {};
  }

  let running: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (running) return;
    running = (async () => {
      const pending = await UserProfileModel.find({ memorySyncedAt: { $exists: false } }).limit(20).lean();
      for (const profile of pending) await syncProfileMemory(profile.userId.toString());
      await syncPendingChatMemories();
    })()
      .catch(error => log.error({ err: error }, "Profile memory sync failed"))
      .finally(() => {
        running = undefined;
      });
  }, SYNC_INTERVAL_MS);

  return () => clearInterval(timer);
}
