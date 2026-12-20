export class InstitutionError extends Error {
  constructor(code, message) { super(message); this.name = "InstitutionError"; this.code = code; }
}
export const fail = (code, message) => { throw new InstitutionError(code, message); };
