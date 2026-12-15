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
