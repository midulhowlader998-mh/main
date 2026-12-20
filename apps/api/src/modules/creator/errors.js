export class CreatorError extends Error {
  constructor(code, message) { super(message); this.name = "CreatorError"; this.code = code; }
}
export const fail = (code, message) => { throw new CreatorError(code, message); };
