export type ErrorCode =
  | "BAD_REQUEST"
  | "VALIDATION_ERROR"
  | "AUTHENTICATION_REQUIRED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "RATE_LIMITED"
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
}
