/** API error with a stable machine-readable code, mirroring AgentMail's { name, code, message, fix } shape. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public fix?: string,
    public extra?: Record<string, unknown>,
  ) {
    super(message);
  }
  toJSON() {
    return {
      name: errorName(this.status),
      code: this.code,
      message: this.message,
      ...(this.fix ? { fix: this.fix } : {}),
      ...(this.extra ?? {}),
    };
  }
}

function errorName(status: number): string {
  return (
    {
      400: "ValidationError",
      401: "UnauthorizedError",
      403: "ForbiddenError",
      404: "NotFoundError",
      409: "ConflictError",
      413: "PayloadTooLargeError",
      422: "UnprocessableEntityError",
      429: "RateLimitError",
      503: "ServiceUnavailableError",
    } as Record<number, string>
  )[status] ?? "ServerError";
}

export const badRequest = (message: string, fix?: string, extra?: Record<string, unknown>) =>
  new ApiError(400, "validation_error", message, fix, extra);
export const unauthorized = (message = "Missing or invalid API key") =>
  new ApiError(401, "unauthorized", message, "Send `Authorization: Bearer rm_...` with a valid API key.");
export const forbidden = (code: string, message: string, fix?: string, extra?: Record<string, unknown>) =>
  new ApiError(403, code, message, fix, extra);
export const notFound = (what: string) => new ApiError(404, "not_found", `${what} not found`);
export const conflict = (code: string, message: string) => new ApiError(409, code, message);
export const unprocessable = (code: string, message: string, fix?: string) => new ApiError(422, code, message, fix);

/**
 * The database was busy, timed out or unreachable, as opposed to a bug or bad input. These map to
 * 503 with Retry-After, so clients retry instead of seeing "Internal server error".
 */
export function isDbUnavailableError(e: unknown): boolean {
  const err = e as { code?: unknown; message?: unknown } | null;
  const code = typeof err?.code === "string" ? err.code : "";
  // 57014 statement timeout or cancel, 55P03 lock timeout, 53300 too many connections, 57P0x shutdown or
  // starting up, 08xxx connection failures, 40001/40P01 serialization failure or deadlock (safe to retry).
  if (["57014", "55P03", "53300", "53400", "57P01", "57P02", "57P03", "40001", "40P01"].includes(code) || code.startsWith("08")) return true;
  if (["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH"].includes(code)) return true;
  const msg = typeof err?.message === "string" ? err.message : "";
  return /timeout exceeded when trying to connect|Connection terminated|Query read timeout|connection timeout|Client has encountered a connection error|terminating connection/i.test(msg);
}

export const serviceUnavailable = () =>
  new ApiError(503, "service_unavailable", "The service is busy. Please retry in a few seconds.", "Retry after the number of seconds in the Retry-After header.");
