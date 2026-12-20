export class AuditError extends Error {
  constructor(code, message) { super(message); this.name = "AuditError"; this.code = code; }
}
export const fail = (code, message) => { throw new AuditError(code, message); };
