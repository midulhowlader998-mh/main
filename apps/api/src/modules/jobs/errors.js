export class JobsError extends Error {
  constructor(code, message) { super(message); this.name = "JobsError"; this.code = code; }
}
export const fail = (code, message) => { throw new JobsError(code, message); };
