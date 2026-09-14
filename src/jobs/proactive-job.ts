import type { FastifyBaseLogger } from "fastify";

import { env } from "../config/index.js";
import { runProactiveMessageScan } from "../services/proactive-messages.js";

export type StoppableJob = () => Promise<void>;

const FIRST_RUN_DELAY_MS = 30_000;

export function startProactiveMessageJob(logger: FastifyBaseLogger): StoppableJob {
  if (!env.PROACTIVE_MESSAGES_ENABLED) {
    logger.info("Proactive message job disabled via PROACTIVE_MESSAGES_ENABLED");
    return async () => undefined;
  }

  if (!env.FCM_SERVICE_ACCOUNT_JSON && !env.FCM_SERVICE_ACCOUNT_B64) {
    logger.warn(
      "Proactive message job enabled but no FCM service account configured; messages will be stored without push notifications. Set FCM_SERVICE_ACCOUNT_JSON to enable pushes."
    );
  }

  let running = false;
  let stopped = false;

  const runScan = async (): Promise<void> => {
    if (running || stopped) return;
    running = true;
    try {
      const summary = await runProactiveMessageScan(logger);
      if (summary.sent > 0 || summary.failed > 0) {
        logger.info({ summary }, "Proactive message scan finished");
      }
    } catch (error) {
      logger.error({ err: error }, "Proactive message scan crashed");
    } finally {
      running = false;
    }
  };

  const firstRun = setTimeout(() => {
    void runScan();
  }, FIRST_RUN_DELAY_MS);
  firstRun.unref?.();

  const interval = setInterval(() => {
    void runScan();
  }, env.PROACTIVE_SCAN_INTERVAL_MINUTES * 60_000);
  interval.unref?.();

  logger.info(
    {
      scanIntervalMinutes: env.PROACTIVE_SCAN_INTERVAL_MINUTES,
      inactivityHours: env.PROACTIVE_INACTIVITY_HOURS,
      dailyLimitHours: env.PROACTIVE_DAILY_LIMIT_HOURS
    },
    "Proactive message job started"
  );

  return async () => {
    stopped = true;
    clearTimeout(firstRun);
    clearInterval(interval);
  };
}
