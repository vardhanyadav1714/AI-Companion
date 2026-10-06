import { env } from "./config/index.js";
import { connectMongoDB, disconnectMongoDB } from "./database/mongodb.js";
import { startMemorySyncJob } from "./jobs/memory-sync-job.js";
import { startProactiveMessageJob } from "./jobs/proactive-job.js";
import { buildApp } from "./app.js";
import { ensureMediaBucket } from "./services/media-storage.js";

async function start(): Promise<void> {
  const app = await buildApp();

  try {
    await connectMongoDB(app.log);
    await ensureMediaBucket();

    await app.listen({
      host: env.HOST,
      port: env.PORT
    });

    const stopProactiveJob = startProactiveMessageJob(app.log);
    const stopMemorySync = startMemorySyncJob(app.log);

    const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
      app.log.info({ signal }, "Shutdown signal received");

      await stopProactiveJob();
      stopMemorySync();
      await app.close();
      await disconnectMongoDB(app.log);

      process.exit(0);
    };

    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  } catch (error) {
    app.log.error({ err: error }, "Failed to start server");
    await app.close();
    process.exit(1);
  }
}

void start();
