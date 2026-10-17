export type ErrorCode =
  | "BAD_REQUEST"
  | "VALIDATION_ERROR"
  | "AUTHENTICATION_REQUIRED"
  | "FORBIDDEN"
  | "MESSAGE_LIMIT_REACHED"
  | "AGE_RESTRICTED"
  | "ONBOARDING_REQUIRED"
  | "VOICE_LIMIT_REACHED"
  | "FAIR_USE_LIMIT_REACHED"
  | "SPEECH_LIMIT_REACHED"
  | "NOT_FOUND"
  | "RATE_LIMITED"
  | "REPLY_IN_PROGRESS"
  | "INTERNAL_SERVER_ERROR"
  | "SERVICE_UNAVAILABLE";

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly statusCode: number;
  public readonly details?: unknown;
  public readonly isOperational = true;

  public constructor(message: string, code: ErrorCode, statusCode: number, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }

  public static badRequest(message = "Bad request", details?: unknown): AppError {
    return new AppError(message, "BAD_REQUEST", 400, details);
  }

  public static notFound(message = "Resource not found", details?: unknown): AppError {
    return new AppError(message, "NOT_FOUND", 404, details);
  }

  public static serviceUnavailable(message = "Service unavailable", details?: unknown): AppError {
    return new AppError(message, "SERVICE_UNAVAILABLE", 503, details);
  }

  public static ageRestricted(minimumAge: number): AppError {
    return new AppError(
      `You must be at least ${minimumAge} years old to use Eva.`,
      "AGE_RESTRICTED",
      403,
      { minimumAge }
    );
  }

  public static messageLimitReached(freeLimit: number): AppError {
    return new AppError(
      `You have used all ${freeLimit} free messages. Premium includes a daily fair-use allowance.`,
      "MESSAGE_LIMIT_REACHED",
      402,
      { freeLimit }
    );
  }
}
