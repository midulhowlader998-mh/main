export class FreelanceError extends Error {
  constructor(code, message) { super(message); this.name = "FreelanceError"; this.code = code; }
}
export const fail = (code, message) => { throw new FreelanceError(code, message); };
