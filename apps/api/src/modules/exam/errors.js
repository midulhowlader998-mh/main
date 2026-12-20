export class ExamError extends Error {
  constructor(code, message) { super(message); this.name = "ExamError"; this.code = code; }
}
export const fail = (code, message) => { throw new ExamError(code, message); };
