export class ReputationError extends Error {
  constructor(code, message) { super(message); this.name = "ReputationError"; this.code = code; }
}
export const fail = (code, message) => { throw new ReputationError(code, message); };
