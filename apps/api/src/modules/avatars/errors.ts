export class AvatarError extends Error {
  code: string;
  statusCode: number;
  details?: Record<string, unknown>;
  constructor(code: string, message: string, statusCode = 422,
              details?: Record<string, unknown>) {
    super(message);
    this.name = "AvatarError";
    this.code = code;
    this.statusCode = statusCode;
    if (details) this.details = details;
  }
}
export const fail = (code: string, message: string, statusCode = 422,
                     details?: Record<string, unknown>): never => {
  throw new AvatarError(code, message, statusCode, details);
};
