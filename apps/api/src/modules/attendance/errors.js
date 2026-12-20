export class AttendanceError extends Error {
  constructor(code, message, details = undefined) {
    super(message ?? code);
    this.name = "AttendanceError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, details) => { throw new AttendanceError(code, message, details); };
