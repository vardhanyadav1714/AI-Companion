import "dotenv/config";
import { z } from "zod";

const nodeEnvSchema = z.enum(["development", "test", "production"]);
const blankAsUndefined = (value: unknown) =>
  typeof value === "string" && value.trim() === "" ? undefined : value;
const portSchema = z.preprocess((value) => {
  if (value === undefined || value === null) return 3000;
  if (typeof value !== "string") return value;

  const trimmed = value.trim();
  if (!trimmed) return 3000;

  const numeric = Number(trimmed);
  return Number.isFinite(numeric) ? numeric : 3000;
}, z.number().int().positive());

const envSchema = z.object({
  NODE_ENV: nodeEnvSchema.default("development"),
  PORT: portSchema.default(3000),
  HOST: z.string().default("0.0.0.0"),
  TRUST_PROXY: z
    .string()
    .optional()
    .default("false")
    .transform((value) => value.toLowerCase() === "true"),
  TRUST_PROXY_CIDRS: z.string().default(""),
  WEB_PROXY_KEY: z.string().min(32).or(z.literal("")).default(""),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  PUBLIC_API_BASE_URL: z.union([z.string().url(), z.literal("")]).default(""),
  MEDIA_STORAGE_ENABLED: z.string().default("false").transform(value => value === "true"),
  MEDIA_S3_ENDPOINT: z.union([z.string().url(), z.literal("")]).default(""),
  MEDIA_S3_REGION: z.string().default("us-east-1"),
  MEDIA_S3_BUCKET: z.string().default("eva-private-media"),
  MEDIA_S3_ACCESS_KEY_ID: z.string().default(""),
  MEDIA_S3_SECRET_ACCESS_KEY: z.string().default(""),
  MEDIA_MAX_BYTES: z.coerce.number().int().min(1024).max(20 * 1024 * 1024).default(10 * 1024 * 1024),
  RECOVERY_SERVICE_URL: z.union([z.string().url(), z.literal("")]).default(""),
  RECOVERY_SERVICE_KEY: z.string().default(""),
  RECOVERY_DELETION_JOURNAL_REQUIRED: z.string().default("false").transform(value => value === "true"),

  MONGODB_URI: z.string().min(1, "MONGODB_URI is required"),
  MONGODB_DATABASE: z.string().min(1, "MONGODB_DATABASE is required"),

  GOOGLE_CLIENT_ID: z.string().optional().default(""),
  GOOGLE_WEB_CLIENT_ID: z.string().optional().default(""),
  GOOGLE_CLIENT_SECRET: z.string().optional().default(""),

  JWT_SECRET: z.string().min(16, "JWT_SECRET must be at least 16 characters"),
  JWT_ACCESS_TOKEN_TTL: z.string().default("15m"),
  JWT_REFRESH_TOKEN_TTL: z.string().default("30d"),
  EMAIL_DAILY_SEND_LIMIT: z.coerce.number().int().min(1).max(100000).default(280),
  VOICE_MAX_SECONDS: z.coerce.number().int().min(5).max(120).default(60),
  VOICE_BILLING_PERIOD_SECONDS_PREMIUM: z.coerce.number().int().min(60).max(7200).default(3600),
  ACCOUNT_DELETION_TOKEN_TTL: z.string().default("10m"),

  EMAIL_PROVIDER: z.enum(["resend", "brevo"]).default("resend"),
  BREVO_API_KEY: z.string().trim().default(""),
  BREVO_FROM_EMAIL: z.preprocess(blankAsUndefined, z.string().trim().email().optional()),
  BREVO_FROM_NAME: z.string().trim().min(1).default("Eva"),
  RESEND_API_KEY: z.string().optional().default(""),
  RESEND_FROM_EMAIL: z.string().optional().default(""),
  PLAY_STORE_TEST_LOGIN_ENABLED: z
    .string()
    .optional()
    .default("false")
    .transform((value) => value.toLowerCase() === "true"),
  PLAY_STORE_TEST_EMAIL: z.preprocess(blankAsUndefined, z.string().email().optional()),
  PLAY_STORE_TEST_OTP: z.preprocess(
    blankAsUndefined,
    z.string().trim().min(4).max(12).optional()
  ),

  RAZORPAY_KEY_ID: z.string().optional().default(""),
  RAZORPAY_KEY_SECRET: z.string().optional().default(""),
  RAZORPAY_SUBSCRIPTION_PLAN_ID: z.string().optional().default("plan_TgMvWQzlmT0eVZ"),
  RAZORPAY_SUBSCRIPTION_PLAN_NAME: z.string().optional().default("Eva Premium Monthly"),
  RAZORPAY_SUBSCRIPTION_AMOUNT: z.coerce.number().int().positive().default(49900),
  RAZORPAY_SUBSCRIPTION_CURRENCY: z.string().optional().default("INR"),
  RAZORPAY_SUBSCRIPTION_TOTAL_COUNT: z.coerce.number().int().positive().default(120),

  SARVAM_API_KEY: z.string().optional().default(""),
  SARVAM_API_BASE_URL: z.string().optional().default("https://api.sarvam.ai"),
  SARVAM_STT_MODEL: z.string().optional().default("saaras:v3"),
  SARVAM_STT_MODE: z.enum(["transcribe", "translate", "verbatim", "translit", "codemix"]).default("transcribe"),
  SARVAM_STT_LANGUAGE_CODE: z.string().optional().default("unknown"),
  SARVAM_TTS_MODEL: z.string().optional().default("bulbul:v3"),
  SARVAM_TTS_LANGUAGE_CODE: z.string().optional().default("hi-IN"),
  SARVAM_TTS_SPEAKER: z.string().optional().default("priya"),
  SARVAM_TTS_SAMPLE_RATE: z.coerce.number().int().positive().default(24000),
  SARVAM_TTS_CODEC: z.string().optional().default("wav"),
  SARVAM_TTS_PACE: z.coerce.number().min(0.5).max(2).default(1),

  STT_PROVIDER: z.enum(["sarvam", "groq"]).default("sarvam"),
  GROQ_API_KEY: z.string().optional().default(""),
  GROQ_STT_MODEL: z.string().optional().default("whisper-large-v3-turbo"),
  TTS_PROVIDER: z.enum(["sarvam", "openai"]).default("sarvam"),
  OPENAI_TTS_API_KEY: z.string().optional().default(""),
  OPENAI_TTS_MODEL: z.string().optional().default("gpt-4o-mini-tts"),
  OPENAI_TTS_VOICE: z.string().optional().default("coral"),
  OPENAI_TTS_INSTRUCTIONS: z
    .string()
    .optional()
    .default(
      "Voice: warm, affectionate, playful young woman. Speak with natural emotion and gentle energy."
    ),

  AI_PROVIDER: z.string().default("openai-compatible"),
  AI_API_BASE_URL: z.string().optional().default(""),
  AI_API_KEY: z.string().optional().default(""),
  AI_MODEL: z.string().optional().default(""),
  AI_REASONING_ENABLED: z.string().default("false").transform(value => value.toLowerCase() === "true"),
  AI_QUALITY_REPAIR_ENABLED: z.string().default("false").transform(value => value.toLowerCase() === "true"),
  AI_MEMORY_MAX_CHARACTERS: z.coerce.number().int().min(180).max(4000).default(1200),
  AI_HISTORY_MESSAGES: z.coerce.number().int().positive().max(20).default(8),
  AI_HISTORY_MAX_CHARACTERS: z.coerce.number().int().min(1000).max(80000).default(12000),
  AI_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().max(600).default(280),
  AI_REPLY_RETRY_ENABLED: z
    .string()
    .optional()
    .default("false")
    .transform((value) => value.toLowerCase() === "true"),

  EMBEDDING_PROVIDER: z.string().default("local-hash"),
  EMBEDDING_API_BASE_URL: z.string().optional().default(""),
  EMBEDDING_API_KEY: z.string().optional().default(""),
  EMBEDDING_MODEL: z.string().optional().default(""),

  MEMORY_SERVICE_ENABLED: z
    .string()
    .optional()
    .default("false")
    .transform((value) => value.toLowerCase() === "true"),
  MEMORY_SERVICE_URL: z.string().optional().default(""),
  MEMORY_SERVICE_API_KEY: z.string().optional().default(""),
  MEMORY_SERVICE_TIMEOUT_MS: z.coerce.number().int().positive().default(4500),

  FCM_SERVICE_ACCOUNT_JSON: z.string().optional().default(""),
  FCM_SERVICE_ACCOUNT_B64: z.string().optional().default(""),
  PAYMENT_CONFIRMATION_TOKEN: z.string().optional().default(""),
  SUBSCRIPTIONS_SERVICE_URL: z.string().default(""),
  SUBSCRIPTIONS_SERVICE_API_KEY: z.string().default(""),

  MESSAGE_LIMIT_ENABLED: z.string().default("true").transform((value) => value.toLowerCase() === "true"),
  FREE_MESSAGE_LIMIT: z.coerce.number().int().min(0).default(10),
  PREMIUM_DAILY_MESSAGE_LIMIT: z.coerce.number().int().min(1).max(5000).default(100),
  TTS_DAILY_CHARACTERS_FREE: z.coerce.number().int().min(0).max(100000).default(1000),
  TTS_BILLING_PERIOD_CHARACTERS_PREMIUM: z.coerce.number().int().min(0).max(1000000).default(10000),
  MINIMUM_USER_AGE: z.coerce.number().int().min(13).max(99).default(18),

  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: z.string().optional().default(""),
  GOOGLE_PLAY_SERVICE_ACCOUNT_B64: z.string().optional().default(""),
  GOOGLE_PLAY_PACKAGE_NAME: z.string().optional().default("com.eva.ai"),
  GOOGLE_PLAY_PRODUCT_IDS: z.string().optional().default("eva_premium_monthly"),

  PROACTIVE_MESSAGES_ENABLED: z
    .string()
    .optional()
    .default("true")
    .transform((value) => value.toLowerCase() === "true"),
  PROACTIVE_SCAN_INTERVAL_MINUTES: z.coerce.number().int().positive().default(15),
  PROACTIVE_INACTIVITY_HOURS: z.coerce.number().min(0.5).max(168).default(8),
  PROACTIVE_DAILY_LIMIT_HOURS: z.coerce.number().min(1).max(168).default(24),
  PROACTIVE_MAX_IDLE_DAYS: z.coerce.number().int().min(0).default(0),
  PROACTIVE_MAX_PER_RUN: z.coerce.number().int().positive().default(100),

  MEMORY_ENABLED: z
    .string()
    .optional()
    .default("true")
    .transform((value) => value.toLowerCase() === "true"),
  MEMORY_SEARCH_MODE: z.enum(["local", "mongodb-vector"]).default("local"),
  MEMORY_VECTOR_INDEX_NAME: z.string().optional().default("eva_memory_vector_index"),
  MEMORY_VECTOR_NUM_CANDIDATES: z.coerce.number().int().positive().default(80),
  MEMORY_MAX_LOCAL_CANDIDATES: z.coerce.number().int().positive().default(200),
  MEMORY_MIN_CONTENT_LENGTH: z.coerce.number().int().positive().default(12),
  TOP_K_MEMORIES: z.coerce.number().int().positive().default(5),
  MEMORY_SIMILARITY_THRESHOLD: z.coerce.number().min(0).max(1).default(0.72),
  MEMORY_SERVICE_SIMILARITY_THRESHOLD: z.coerce.number().min(0).max(1).default(0.2),
  SUMMARY_MESSAGE_THRESHOLD: z.coerce.number().int().positive().default(30),

  CORS_ORIGIN: z.string().default("http://localhost:3000"),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(120),
  RATE_LIMIT_TIME_WINDOW: z.string().default("1 minute")
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const formattedErrors = parsed.error.issues
    .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
    .join("\n");

  throw new Error(`Invalid environment configuration:\n${formattedErrors}`);
}

export const env = parsed.data;

export type AppEnv = typeof env;
