export class BookingError extends Error {
  constructor(code, message, details = undefined) {
    super(message ?? code);
    this.name = "BookingError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, details) => { throw new BookingError(code, message, details); };
