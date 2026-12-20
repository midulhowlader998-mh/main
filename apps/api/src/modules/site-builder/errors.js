export class SiteBuilderError extends Error {
  constructor(code, message) { super(message); this.name = "SiteBuilderError"; this.code = code; }
}
export const fail = (code, message) => { throw new SiteBuilderError(code, message); };
