export class FeesError extends Error {
  constructor(code, message) { super(message); this.name = "FeesError"; this.code = code; }
}
export const fail = (code, message) => { throw new FeesError(code, message); };
