import { env } from "./config/index.js";
import { connectMongoDB, disconnectMongoDB } from "./database/mongodb.js";
import { startProactiveMessageJob } from "./jobs/proactive-job.js";
import { buildApp } from "./app.js";
import { UserProfileModel } from "./models/user-profile.model.js";
import { syncProfileMemory, syncPendingChatMemories } from "./services/companion-memory.js";

async function start(): Promise<void> {
  const app = await buildApp();

  try {
    await connectMongoDB(app.log);

    await app.listen({
      host: env.HOST,
      port: env.PORT
    });

    const stopProactiveJob = startProactiveMessageJob(app.log);
    let profileSync: Promise<void> | undefined;
    const timer = setInterval(() => {
      if (profileSync) return;
      profileSync = (async () => {
        const pending = await UserProfileModel.find({ memorySyncedAt: { $exists: false } }).limit(20).lean();
        for (const profile of pending) await syncProfileMemory(profile.userId.toString());
        await syncPendingChatMemories();
      })().catch(error => app.log.error({ err: error }, "Profile memory sync failed")).finally(() => { profileSync = undefined; });
    }, 60000);

    const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
      app.log.info({ signal }, "Shutdown signal received");

      await stopProactiveJob();
      clearInterval(timer);
      await profileSync;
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
