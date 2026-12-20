export class AdsError extends Error {
  constructor(code, message) { super(message); this.name = "AdsError"; this.code = code; }
}
export const fail = (code, message) => { throw new AdsError(code, message); };
