import mongoose from "mongoose";
import type { FastifyBaseLogger } from "fastify";

import { env } from "../config/index.js";
import { PaymentConfirmationModel } from "../models/payment-confirmation.model.js";

export type MongoHealth = {
  connected: boolean;
  readyState: number;
  database?: string;
};

export async function connectMongoDB(logger: FastifyBaseLogger): Promise<void> {
  mongoose.set("strictQuery", true);

  await mongoose.connect(env.MONGODB_URI, {
    dbName: env.MONGODB_DATABASE,
    serverSelectionTimeoutMS: 5000,
    autoIndex: env.NODE_ENV !== "production"
  });
  await PaymentConfirmationModel.createIndexes();

  logger.info(
    {
      database: env.MONGODB_DATABASE,
      readyState: mongoose.connection.readyState
    },
    "MongoDB connected"
  );
}

export async function disconnectMongoDB(logger: FastifyBaseLogger): Promise<void> {
  await mongoose.disconnect();
  logger.info("MongoDB disconnected");
}

export function getMongoHealth(): MongoHealth {
  const { readyState, name } = mongoose.connection;

  return {
    connected: readyState === 1,
    readyState,
    ...(name ? { database: name } : {})
  };
}
