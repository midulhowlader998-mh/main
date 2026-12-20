export class CoursesError extends Error {
  constructor(code, message, details = undefined) {
    super(message ?? code);
    this.name = "CoursesError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}
export const fail = (code, message, details) => { throw new CoursesError(code, message, details); };
