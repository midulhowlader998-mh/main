export class DomainsError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "DomainsError";
    this.code = code;
    this.details = details;
  }
}
export const fail = (code, message, details) => {
  throw new DomainsError(code, message, details);
};
